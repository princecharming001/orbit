import { useCallback, useEffect, useState } from 'react';
import { useFeature } from '../../engine/features';
import { ADD_TO_CLAUDE } from '../../integrations/connector';
import { type ConnectedApp, callApi, isServerUser } from '../../integrations/orbitApi';
import { useToast } from '../../ui';
import { AppMark } from '../IntegrationRow';
import { useBecomeMember } from '../useBecomeMember';
import { ConnectorRow, PanelBody, TextAction, useConnectorPanel } from './Connector';
import { SettingsRow } from './kit';

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** Orbit inside Claude: the assistants this student connected, each with Disconnect, and the way to add Claude. */
export function ConnectedApps({ userId }: { userId: string }) {
  const open = useFeature('assistants', userId);
  const toast = useToast();
  const panel = useConnectorPanel('assistants');
  const [apps, setApps] = useState<ConnectedApp[]>();
  const [member, setMember] = useState(true);
  const becomeMember = useBecomeMember();
  const [ending, setEnding] = useState<string>();
  const load = useCallback(async () => {
    if (!isServerUser(userId)) return;
    const r = await callApi('/connect/apps', {});
    if (!r.ok) return;
    setApps(r.value.apps);
    setMember(r.value.member);
  }, [userId]);
  useEffect(() => {
    void load();
    // back from Claude's window, where one may just have been added
    const back = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [load]);
  // before it is launched there is nothing to offer, but what is connected can always be ended
  if (!open && !apps?.length) return null;
  const end = async (a: ConnectedApp) => {
    setEnding(a.id);
    const r = await callApi('/connect/apps/disconnect', { id: a.id });
    setEnding(undefined);
    if (!r.ok) return toast.push({ text: r.message, tone: 'bad' });
    setApps((had) => had?.filter((x) => x.id !== a.id));
  };
  return (
    <ConnectorRow
      testId="settings-assistants"
      mark={<AppMark logo="claude.ai">AI</AppMark>}
      name="Orbit in Claude"
      line="Ask Claude about your people and your messages."
      panel={panel}
      state={
        apps?.length
          ? member
            ? { tone: 'good', label: 'Connected' }
            : { tone: 'warn', label: 'Paused' }
          : undefined
      }
    >
      <PanelBody>
        <div className="divide-y divide-line-2">
          {apps?.map((a) => (
            <SettingsRow
              key={a.id}
              label={a.name}
              description={
                !member
                  ? 'Paused until you are a member again'
                  : a.lastUsedAt
                    ? `Last used ${day(a.lastUsedAt)}`
                    : `Connected ${day(a.connectedAt)}, not used yet`
              }
              control={
                <TextAction tone="bad" disabled={ending === a.id} onClick={() => void end(a)}>
                  Disconnect
                </TextAction>
              }
            />
          ))}
          {open && !apps?.some((a) => a.host === 'claude') && (
            <SettingsRow
              label="Claude"
              description={
                <>
                  {!member && 'Part of the membership. '}
                  <a href={`${import.meta.env.BASE_URL}claude/`} target="_blank" rel="noreferrer">
                    How it works
                  </a>
                </>
              }
              control={
                !member ? (
                  <TextAction onClick={() => becomeMember('/settings/integrations')}>
                    Become a member
                  </TextAction>
                ) : (
                  <TextAction onClick={() => window.open(ADD_TO_CLAUDE, '_blank', 'noopener,noreferrer')}>
                    Connect
                  </TextAction>
                )
              }
            />
          )}
        </div>
      </PanelBody>
    </ConnectorRow>
  );
}
