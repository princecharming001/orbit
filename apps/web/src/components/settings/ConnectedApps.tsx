import { useCallback, useEffect, useState } from 'react';
import { useFeature } from '../../engine/features';
import { type ConnectedApp, callApi, isServerUser } from '../../integrations/orbitApi';
import { useToast } from '../../ui';
import { TextAction } from './Connector';
import { SettingsCard, SettingsRow } from './kit';

/** Claude's own "add a connector" window with Orbit filled in; nothing is added until the student confirms there. */
export const ADD_TO_CLAUDE = `https://claude.ai/customize/connectors?${new URLSearchParams({
  modal: 'add-custom-connector',
  connectorName: 'Orbit',
  connectorUrl: 'https://mcp.tryorbit.today/mcp',
})}`;

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** The assistants this student connected to Orbit, each with Disconnect, and the way to add Claude. */
export function ConnectedApps({ userId }: { userId: string }) {
  const open = useFeature('assistants', userId);
  const toast = useToast();
  const [apps, setApps] = useState<ConnectedApp[]>();
  const [ending, setEnding] = useState<string>();
  const load = useCallback(async () => {
    if (!isServerUser(userId)) return;
    const r = await callApi('/connect/apps', {});
    if (r.ok) setApps(r.value.apps);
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
    <SettingsCard title="Use Orbit in Claude" id="assistants" data-testid="settings-assistants">
      {apps?.map((a) => (
        <SettingsRow
          key={a.id}
          label={a.name}
          description={
            a.lastUsedAt ? `Last used ${day(a.lastUsedAt)}` : `Connected ${day(a.connectedAt)}, not used yet`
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
            <a href={`${import.meta.env.BASE_URL}claude/`} target="_blank" rel="noreferrer">
              How it works
            </a>
          }
          control={
            <TextAction onClick={() => window.open(ADD_TO_CLAUDE, '_blank', 'noopener,noreferrer')}>
              Connect
            </TextAction>
          }
        />
      )}
    </SettingsCard>
  );
}
