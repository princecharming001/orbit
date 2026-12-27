/**
 * Settings, Stop buttons (its address is still /settings/launch): the owner's switches. Shown only to the owner's
 * account (`isOwner`); every group asks the server and is left out when it answers 404 or 403.
 *
 * The stop buttons first, since the owner comes here in an emergency (`StopRows`), then the features the owner can
 * switch on for every student (`FeatureRows`), then how fast Orbit answered in this browser (`SpeedRows`). The stop
 * buttons:
 * sending, the automated LinkedIn warm-ups and new sign-ups. Each is on unless the owner turns it off, which asks first
 * and holds everywhere within half a minute, with nothing rebuilt. Orbit offers no optional source (Instagram, X and
 * texts are not read), so there are no source switches here.
 */
import { Briefcase, Flame, MessageSquareText, Send, UserPlus } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { AppMark, IntegrationRow, RowGroup, RowStatus } from '../../components/IntegrationRow';
import { SettingsHeader } from '../../components/settings/kit';
import {
  accountUser,
  callApi,
  isSignedIn,
  refreshAccount,
  refreshOwner,
  subscribeSession,
} from '../../integrations/orbitApi';
import { useLastAnswer } from '../../lib/useLastAnswer';
import { Button, Modal, Switch, useToast } from '../../ui';
import { SpeedRows } from './Speed';

/** The Stop buttons section is in the menu for the owner's account only. */
export function isOwnerAccount(): boolean {
  return accountUser()?.isOwner === true;
}

let askedOwner = false;

/** Whether this is the owner's account, asked of the server once a visit and followed as the session changes. */
export function useIsOwner(): boolean {
  const [owner, setOwner] = useState(isOwnerAccount);
  useEffect(() => {
    const off = subscribeSession(() => setOwner(isOwnerAccount()));
    if (isSignedIn() && !askedOwner) {
      askedOwner = true;
      void refreshOwner().then(setOwner, () => {
        askedOwner = false;
      });
    }
    return off;
  }, []);
  return owner;
}

export function LaunchSection() {
  return (
    <div className="pb-10" data-testid="settings-launch">
      <SettingsHeader
        title="Stop buttons"
        description="Stop what Orbit does for everyone, or turn a feature on for every student. Nothing is rebuilt: students see the change the next time Orbit asks."
      />
      <StopRows />
      <FeatureRows />
      <SpeedRows />
    </div>
  );
}

/** Plan 44 §9.4: the features the owner can switch on for every student. */
const FEATURE_NAMES: Record<string, { name: string; line: string; icon?: 'comments' }> = {
  roles: {
    name: 'Roles tab',
    line: 'Roles that fit each student, with a score out of 10 and who they know there',
  },
  // plan 46: comments on hiring posts, written for the student and posted from their own LinkedIn
  comments: {
    name: 'Comments tab',
    line: 'Hiring posts on LinkedIn with a comment written for each, posted from the student’s own account',
    icon: 'comments',
  },
  google_via_composio: {
    name: 'Gmail through Composio',
    line: 'New sign-ins give a name only, then connect Gmail and Calendar through Composio',
  },
  assistants: {
    name: 'Orbit in Claude',
    line: 'Students can connect Orbit to Claude and other assistants',
  },
};

/**
 * The owner's switch for a feature (GET /admin/features, PUT /admin/features/:feature): on, students see it the next
 * time Orbit asks; off, the tab, its chat tool and its card go. A server from before the switch answers 404, and the
 * group is left out.
 *
 * The switch is the public one. The owner's own account is shown every feature whatever it says (the server adds them
 * to `features` on /auth/me for the owner), so the owner tries a tab before launching it, and the row says so.
 */
function FeatureRows() {
  const toast = useToast();
  // The switches as they stood the last time this page was open in this visit, there at once and read again behind.
  // A press says "on" or "off" outright, never "the other one", so a switch drawn a moment out of date cannot be
  // flipped the wrong way. The stop buttons below are not kept at all: what they say must be the server's.
  const [kept, setRows, , forget] = useLastAnswer<{ feature: string; offered: boolean }[]>(
    `launch:features:${accountUser()?.id ?? ''}`,
    { visitOnly: true },
  );
  const rows = kept;
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const load = useCallback(async () => {
    const r = await callApi('/admin/features', {});
    if (r.ok) setRows(r.value.features.filter((f) => FEATURE_NAMES[f.feature]));
    else forget();
  }, [setRows, forget]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!rows?.length) return null;
  const set = async (feature: string, offered: boolean) => {
    setBusy(feature);
    setError(undefined);
    try {
      const r = await callApi(`/admin/features/${feature}`, { offered });
      if (!r.ok) {
        setError(r.message);
        return;
      }
      const name = FEATURE_NAMES[feature]?.name ?? feature;
      toast.push({
        text: offered
          ? `${name} is on for every student.`
          : `${name} is off. Students no longer see it. You still do, to try it.`,
        tone: offered ? 'good' : undefined,
      });
      await load();
      // the owner is a student too: their own side bar follows at once
      await refreshAccount().catch(() => undefined);
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <div className="mt-6" data-testid="launch-features">
      <RowGroup title="Features">
        {rows.map((f) => (
          <IntegrationRow
            key={f.feature}
            testId={`launch-feature-${f.feature}`}
            mark={
              <AppMark>
                {FEATURE_NAMES[f.feature]?.icon === 'comments' ? (
                  <MessageSquareText size={16} aria-hidden />
                ) : (
                  <Briefcase size={16} aria-hidden />
                )}
              </AppMark>
            }
            name={FEATURE_NAMES[f.feature]!.name}
            status={
              <RowStatus tone={f.offered ? 'good' : 'muted'} testId={`launch-feature-${f.feature}-state`}>
                {f.offered ? 'On for every student' : 'Off for students'}
              </RowStatus>
            }
            line={
              <span data-testid={`launch-feature-${f.feature}-line`}>
                {FEATURE_NAMES[f.feature]!.line}
                {f.offered ? '' : '. Only you see it for now, to try it first'}
              </span>
            }
            actions={
              <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
                Offered to students
                <Switch
                  checked={f.offered}
                  label={`Offer the ${FEATURE_NAMES[f.feature]!.name} to students`}
                  busy={busy === f.feature}
                  onChange={(next) => void set(f.feature, next)}
                  data-testid={`launch-feature-${f.feature}-switch`}
                />
              </label>
            }
          />
        ))}
      </RowGroup>
      {error && (
        <p className="mt-3 text-[12.5px] text-bad" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The owner's stop buttons (GET /admin/switches, PUT /admin/switches/:name): what Orbit does to the outside world,
 * each on unless turned off. `off` is what the confirmation says before one is turned off. The server still lists an
 * `auto_sends` switch; it is not shown, since Orbit never sends on its own and the code refuses such sends anyway.
 */
export const STOPS: Record<string, { name: string; line: string; off: string; icon: ReactNode }> = {
  sends: {
    name: 'Sending',
    line: 'Every email and message a student sends through Orbit',
    off: 'Nothing goes out for any student. Emails they approve are kept and go out when you turn this back on. A LinkedIn message goes back to their drafts for them to send again.',
    icon: <Send size={16} aria-hidden />,
  },
  warmups: {
    name: 'LinkedIn warm-ups',
    line: 'The automated warm-up steps on LinkedIn: the profile view, the like and the comment',
    off: 'No warm-up step runs for any student. Each warm-up keeps its place and carries on when you turn this back on.',
    icon: <Flame size={16} aria-hidden />,
  },
  signups: {
    name: 'New sign-ups',
    line: 'New people creating an Orbit account with Google',
    off: 'Nobody new can create an account. They are told Orbit is not taking new sign-ups right now. Students who already have an account sign in as usual.',
    icon: <UserPlus size={16} aria-hidden />,
  },
};

/** "On", or "Off" with how many messages are waiting behind it. */
export function stopStateWords(s: { on: boolean; held: number }): string {
  if (s.on) return 'On';
  return s.held > 0 ? `Off · ${s.held} ${s.held === 1 ? 'message is' : 'messages are'} waiting` : 'Off';
}

function StopRows() {
  const toast = useToast();
  const [rows, setRows] = useState<{ name: string; on: boolean; held: number }[] | null>();
  const [busy, setBusy] = useState<string>();
  const [stopping, setStopping] = useState<string>();
  const [error, setError] = useState<string>();
  const load = useCallback(async () => {
    const r = await callApi('/admin/switches', {});
    if (r.ok) setRows(r.value.switches.filter((s) => STOPS[s.name]));
    else setRows(null);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  // a server from before the stop buttons answers 404: the group is left out
  if (!rows?.length) return null;
  const set = async (name: string, on: boolean) => {
    setBusy(name);
    setError(undefined);
    try {
      const r = await callApi(`/admin/switches/${name}`, { on });
      if (!r.ok) {
        setError(r.message);
        return;
      }
      const label = STOPS[name]?.name ?? name;
      const resumed = r.value.resumed ?? 0;
      toast.push({
        text: on
          ? `${label} is back on.${resumed > 0 ? ` ${resumed} waiting ${resumed === 1 ? 'message goes' : 'messages go'} out now.` : ''}`
          : `${label} is off. It holds everywhere within half a minute.`,
        tone: on ? 'good' : undefined,
      });
      await load();
    } finally {
      setBusy(undefined);
      setStopping(undefined);
    }
  };
  return (
    <div className="mt-6" data-testid="launch-stops">
      <RowGroup title="Stop for everyone">
        {rows.map((s) => (
          <IntegrationRow
            key={s.name}
            testId={`launch-stop-${s.name}`}
            mark={<AppMark>{STOPS[s.name]!.icon}</AppMark>}
            name={STOPS[s.name]!.name}
            status={
              <RowStatus tone={s.on ? 'good' : 'muted'} testId={`launch-stop-${s.name}-state`}>
                {stopStateWords(s)}
              </RowStatus>
            }
            line={<span data-testid={`launch-stop-${s.name}-line`}>{STOPS[s.name]!.line}</span>}
            actions={
              <Switch
                checked={s.on}
                label={STOPS[s.name]!.name}
                busy={busy === s.name}
                title={s.on ? 'Turn it off' : 'Turn it back on'}
                // turning one off asks first; turning it back on is one tap
                onChange={(next) => (next ? void set(s.name, true) : setStopping(s.name))}
                data-testid={`launch-stop-${s.name}-switch`}
              />
            }
          />
        ))}
      </RowGroup>
      {error && (
        <p className="mt-3 text-[12.5px] text-bad" role="alert" data-testid="launch-stop-error">
          {error}
        </p>
      )}
      <Modal
        open={!!stopping}
        onClose={() => setStopping(undefined)}
        title={stopping ? `Turn ${STOPS[stopping]!.name.toLowerCase()} off for everyone?` : ''}
        width={440}
      >
        <div className="space-y-3 text-[13.5px] text-ink-2" data-testid="launch-stop-confirm">
          <p>{stopping ? STOPS[stopping]!.off : ''}</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setStopping(undefined)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={!!busy}
              onClick={() => stopping && void set(stopping, false)}
              data-testid="launch-stop-confirm-off"
            >
              Turn it off
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
