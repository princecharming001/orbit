/**
 * Settings, Launch: the owner's switch for each optional source (plan 43 §3.1, the owner's instruction to launch each
 * one with a single switch and no redeploy). Shown only to the owner's account (`isOwner`), and only when the server
 * answers GET /admin/sources (anyone else gets 404).
 *
 * One row per source with "Offered to students", whether it is ready in plain words, and how many students have it
 * on. Taking a source away asks first. Students read what is offered from GET /sources, so a source switched on here
 * shows up for them on their next read, with nothing rebuilt.
 *
 * Below them, the stop buttons (`StopRows`): sending, what Orbit sends on its own, the automated LinkedIn warm-ups
 * and new sign-ups. Each is on unless the owner turns it off, which asks first and holds everywhere within half a
 * minute, with nothing rebuilt.
 */
import type { OptionalSource } from '@orbit/core';
import {
  Briefcase,
  Flame,
  Instagram,
  MessageCircle,
  MessageSquareText,
  Send,
  Twitter,
  UserPlus,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { AppMark, IntegrationRow, RowGroup, RowStatus } from '../../components/IntegrationRow';
import { SettingsHeader } from '../../components/settings/kit';
import { loadSources } from '../../engine/sources';
import {
  type AdminSourcesResponse,
  accountUser,
  callApi,
  isSignedIn,
  refreshAccount,
  refreshOwner,
  subscribeSession,
} from '../../integrations/orbitApi';
import { Button, Modal, SkeletonRows, Switch, useToast } from '../../ui';

type Row = AdminSourcesResponse['sources'][number];

const NAMES: Record<OptionalSource, string> = { instagram: 'Instagram', x: 'X', imessage: 'Texts' };

/** "Ready", or what the server says is missing, in its own plain words. */
export function readinessWords(r: Pick<Row, 'ready' | 'missing'>): string {
  if (r.ready && !r.missing.length) return 'Ready';
  if (!r.missing.length) return 'Not ready yet';
  const words = r.missing.map((m) => m.charAt(0).toLowerCase() + m.slice(1).replace(/\.$/, ''));
  const list = words.length === 1 ? words[0]! : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
  return `Needs ${list}`;
}

/** "3 students have it on · 5 connected" */
export function studentsWords(s: Row['students']): string {
  const on = `${s.on} ${s.on === 1 ? 'student has' : 'students have'} it on`;
  return s.connected > s.on ? `${on} · ${s.connected} connected` : on;
}

/** The Launch section is in the menu for the owner's account only. */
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

const MARKS: Record<OptionalSource, ReactNode> = {
  instagram: <Instagram size={16} aria-hidden />,
  x: <Twitter size={16} aria-hidden />,
  imessage: <MessageCircle size={16} aria-hidden />,
};
// Instagram has none: the icon service has no picture for it and only answers 404
const LOGOS: Partial<Record<OptionalSource, string>> = { x: 'x.com' };

export function LaunchSection() {
  const toast = useToast();
  const [rows, setRows] = useState<Row[] | null>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<OptionalSource>();
  const [taking, setTaking] = useState<OptionalSource>();
  const load = useCallback(async () => {
    const r = await callApi('/admin/sources', {});
    if (r.ok) {
      setRows(r.value.sources);
      setError(undefined);
    } else if (r.status === 404 || r.status === 403) setRows(null);
    else setError(r.message);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const set = async (source: OptionalSource, offered: boolean) => {
    setBusy(source);
    setError(undefined);
    try {
      const r = await callApi(`/admin/sources/${source}`, { offered });
      if (!r.ok) {
        const row = rows?.find((x) => x.source === source);
        const missing = (r.body?.missing as string[] | undefined) ?? row?.missing ?? [];
        setError(
          r.code === 'not_ready'
            ? `${NAMES[source]} cannot be offered yet. ${readinessWords({ ready: false, missing })}.`
            : r.code === 'env_listed'
              ? `${NAMES[source]} is set on the server (ORBIT_EXTRA_SOURCES), so it stays on until that setting changes.`
              : r.message,
        );
        await load();
        return;
      }
      toast.push({
        text: offered
          ? `${NAMES[source]} is offered to students. They see it the next time Orbit asks.`
          : `${NAMES[source]} is taken away. It stops being read.`,
        tone: offered ? 'good' : undefined,
      });
      await load();
      // the owner is a student too: their own Settings follows at once
      await loadSources().catch(() => undefined);
    } finally {
      setBusy(undefined);
      setTaking(undefined);
    }
  };
  const header = (
    <SettingsHeader
      title="Launch"
      description="Offer an optional source to every student, or take it away. Nothing is rebuilt: students see the change the next time Orbit asks."
    />
  );
  // not the owner after all (the server says so): nothing to show
  if (rows === null) return header;
  if (rows === undefined && !error)
    return (
      <>
        {header}
        <SkeletonRows rows={3} avatar={36} divided testId="launch-loading" />
      </>
    );
  return (
    <div className="pb-10" data-testid="settings-launch">
      {header}
      <RowGroup title="Optional sources">
        {(rows ?? []).map((r) => (
          <IntegrationRow
            key={r.source}
            testId={`launch-${r.source}`}
            mark={<AppMark logo={LOGOS[r.source]}>{MARKS[r.source]}</AppMark>}
            name={NAMES[r.source]}
            status={
              <RowStatus tone={r.ready ? 'good' : 'muted'} testId={`launch-${r.source}-ready`}>
                {readinessWords(r)}
              </RowStatus>
            }
            line={
              <span data-testid={`launch-${r.source}-students`}>
                {studentsWords(r.students)}
                {r.env ? ' · Set on the server' : ''}
              </span>
            }
            actions={
              <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
                Offered to students
                <Switch
                  checked={r.offered}
                  label={`Offer ${NAMES[r.source]} to students`}
                  busy={busy === r.source}
                  // a source that is not ready cannot be offered; one already offered can always be taken away
                  disabled={(!r.offered && !r.ready) || r.env}
                  title={!r.offered && !r.ready ? readinessWords(r) : r.offered ? 'Take it away' : 'Offer it'}
                  onChange={(next) => (next ? void set(r.source, true) : setTaking(r.source))}
                  data-testid={`launch-${r.source}-switch`}
                />
              </label>
            }
          />
        ))}
      </RowGroup>
      <FeatureRows />
      <StopRows />
      {error && (
        <p className="mt-3 text-[12.5px] text-bad" role="alert" data-testid="launch-error">
          {error}
        </p>
      )}
      <Modal
        open={!!taking}
        onClose={() => setTaking(undefined)}
        title={taking ? `Take ${NAMES[taking]} away from students?` : ''}
        width={440}
      >
        <div className="space-y-3 text-[13.5px] text-ink-2" data-testid="launch-confirm">
          <p>
            Students who connected it keep what Orbit took, and it stops being read. They are told once. Turn
            it on again within 30 days and it comes back as it was.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setTaking(undefined)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={!!busy}
              onClick={() => taking && void set(taking, false)}
              data-testid="launch-confirm-take"
            >
              Take it away
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/** Plan 44 §9.4: the features the owner can switch on for every student, beside the sources. */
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
};

/**
 * The owner's switch for a feature (GET /admin/features, PUT /admin/features/:feature), as the source switches work:
 * on, students see it the next time Orbit asks; off, the tab, its chat tool and its card go. A server from before the
 * switch answers 404, and the group is left out.
 *
 * The switch is the public one. The owner's own account is shown every feature whatever it says (the server adds them
 * to `features` on /auth/me for the owner), so the owner tries a tab before launching it, and the row says so.
 */
function FeatureRows() {
  const toast = useToast();
  const [rows, setRows] = useState<{ feature: string; offered: boolean }[] | null>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const load = useCallback(async () => {
    const r = await callApi('/admin/features', {});
    if (r.ok) setRows(r.value.features.filter((f) => FEATURE_NAMES[f.feature]));
    else setRows(null);
  }, []);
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
    off: 'Nothing goes out for any student. Emails they approve are kept and go out when you turn this back on. A LinkedIn, Instagram or X message goes back to their drafts for them to send again.',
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
      <RowGroup title="Stop buttons">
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
