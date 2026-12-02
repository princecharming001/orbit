/**
 * Settings, Integrations, drawn the way a connectors page reads: one row per app (its tile, its name, one plain line
 * on what connecting it does) with a single word on the right, Connect, or where it stands and Manage. Everything
 * else about the app (where it stands in full, Sync now, sign in again, its own settings, disconnect) opens in the
 * side panel the rest of Orbit uses, one at a time.
 *
 * The page wraps its rows in `<ConnectorPanels>`, which keeps which panel is open and what each row reported (whether
 * it is connected, its last sync) for the count and the activity line. A row drawn on its own, as the tests draw
 * them, keeps its own panel.
 */
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cx, Drawer, Spinner } from '../../ui';

export type ConnectorTone = 'good' | 'warn' | 'off';

/** Where a connected app stands, in a word or two: "Connected", "Signed out", "Off". */
export interface ConnectorState {
  tone: ConnectorTone;
  label: string;
}

/** What a row tells the page: whether it is connected, and when it last synced. */
export interface ConnectorReport {
  name: string;
  connected: boolean;
  lastSyncedAt?: string;
}

interface Panels {
  open?: string;
  setOpen: (id: string | undefined) => void;
  report: (id: string, r: ConnectorReport | undefined) => void;
  reports: Record<string, ConnectorReport>;
}

const PanelsCtx = createContext<Panels | null>(null);

export function ConnectorPanels({
  open,
  onOpen,
  children,
}: {
  /** the panel open now (the page opens one for a link to a setting inside it) */
  open?: string;
  onOpen: (id: string | undefined) => void;
  children: ReactNode;
}) {
  const [reports, setReports] = useState<Record<string, ConnectorReport>>({});
  const report = useCallback((id: string, r: ConnectorReport | undefined) => {
    setReports((cur) => {
      const had = cur[id];
      if (!r) {
        if (!had) return cur;
        const { [id]: _, ...rest } = cur;
        return rest;
      }
      if (had && had.connected === r.connected && had.lastSyncedAt === r.lastSyncedAt && had.name === r.name)
        return cur;
      return { ...cur, [id]: r };
    });
  }, []);
  const value = useMemo(() => ({ open, setOpen: onOpen, report, reports }), [open, onOpen, report, reports]);
  return <PanelsCtx.Provider value={value}>{children}</PanelsCtx.Provider>;
}

/** What every row on the page reported, by its id. */
export function useConnectorReports(): Record<string, ConnectorReport> {
  return useContext(PanelsCtx)?.reports ?? {};
}

export interface PanelControl {
  open: boolean;
  show: () => void;
  hide: () => void;
}

/** One app's panel: open or not, and the way to open and close it. */
export function useConnectorPanel(id: string): PanelControl {
  const ctx = useContext(PanelsCtx);
  const [own, setOwn] = useState(false);
  if (!ctx) return { open: own, show: () => setOwn(true), hide: () => setOwn(false) };
  return {
    open: ctx.open === id,
    show: () => ctx.setOpen(id),
    // closing this panel never closes another that opened since
    hide: () => {
      if (ctx.open === id) ctx.setOpen(undefined);
    },
  };
}

/** Tell the page whether this app is connected and when it last synced (nothing while it is still loading). */
export function useConnectorReport(id: string, r: ConnectorReport | undefined) {
  const ctx = useContext(PanelsCtx);
  const key = r ? `${r.name}|${r.connected}|${r.lastSyncedAt ?? ''}` : '';
  const latest = useRef(r);
  latest.current = r;
  // an app that stops being offered (or is still loading) takes its report back
  useEffect(() => {
    ctx?.report(id, latest.current);
  }, [key]);
  useEffect(() => () => ctx?.report(id, undefined), []);
}

/** A word on the right of a row, or at the foot of a panel: Connect, Manage, Disconnect. */
export function TextAction({
  children,
  onClick,
  disabled,
  tone,
  testId,
  className,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  tone?: 'bad' | 'quiet';
  testId?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cx(
        'inline-flex h-8 items-center whitespace-nowrap rounded-md text-[13.5px] font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50 disabled:no-underline',
        tone === 'bad' ? 'text-bad' : tone === 'quiet' ? 'text-ink-3 hover:text-ink' : 'text-ink',
        className,
      )}
      data-testid={testId}
    >
      {children}
    </button>
  );
}

/** "• Connected": a small dot and a word, green when all is well, amber when it needs the student. */
export function StateLabel({ state, testId }: { state: ConnectorState; testId?: string }) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 whitespace-nowrap text-[13px]',
        state.tone === 'warn' ? 'text-warn' : 'text-ink-3',
      )}
      data-testid={testId}
    >
      <span
        className={cx(
          'h-1.5 w-1.5 shrink-0 rounded-full',
          state.tone === 'good' ? 'bg-good' : state.tone === 'warn' ? 'bg-warn' : 'bg-ink-3/50',
        )}
        aria-hidden
      />
      {/* on a phone the dot alone says it; the word stays for screen readers */}
      <span className="sr-only @md:not-sr-only">{state.label}</span>
    </span>
  );
}

/**
 * One app on the page. `state` is where a connected app stands (it then offers Manage); without it the row offers
 * Connect, or says why it cannot (`unavailable`). `busy` shows what is under way in place of either. The name and its
 * line open the panel too, so an app's own settings are reachable before it is connected.
 */
export function ConnectorRow({
  testId,
  mark,
  name,
  line,
  state,
  busy,
  unavailable,
  onConnect,
  connectLabel = 'Connect',
  manage,
  panel,
  panelTitle,
  panelLine,
  children,
}: {
  testId: string;
  mark: ReactNode;
  name: string;
  line: ReactNode;
  state?: ConnectorState;
  busy?: string;
  unavailable?: ReactNode;
  onConnect?: () => void;
  connectLabel?: string;
  /** a row that is a setting, not an app: Manage alone, with no state beside it */
  manage?: boolean;
  panel: PanelControl;
  /** the panel's heading, when it is not the name */
  panelTitle?: string;
  /** the line at the top of the panel; the row's own line when it is plain words */
  panelLine?: ReactNode;
  /** what the panel holds */
  children: ReactNode;
}) {
  let right: ReactNode;
  if (busy)
    right = (
      <span
        className="inline-flex max-w-[11rem] items-center gap-1.5 text-[13px] text-ink-3"
        role="status"
        data-testid={`${testId}-busy`}
      >
        <Spinner className="h-3 w-3 shrink-0 border-[1.5px]" />
        <span className="truncate">{busy}</span>
      </span>
    );
  else if (state)
    right = (
      <>
        <StateLabel state={state} testId={`${testId}-state`} />
        <TextAction onClick={panel.show} testId={`${testId}-manage`}>
          Manage
        </TextAction>
      </>
    );
  else if (manage)
    right = (
      <TextAction onClick={panel.show} testId={`${testId}-manage`}>
        Manage
      </TextAction>
    );
  else if (unavailable) right = <span className="text-[13px] text-ink-3">{unavailable}</span>;
  else if (onConnect)
    right = (
      <TextAction onClick={onConnect} testId={`${testId}-connect`}>
        {connectLabel}
      </TextAction>
    );
  return (
    <>
      <div className="flex items-center gap-4 py-3.5" data-testid={testId}>
        <button
          type="button"
          onClick={panel.show}
          aria-haspopup="dialog"
          className="group -my-1 flex min-w-0 flex-1 items-center gap-3.5 rounded-lg py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          data-testid={`${testId}-open`}
        >
          {mark}
          <span className="min-w-0">
            <span className="block text-[14px] font-medium leading-5 text-ink group-hover:underline underline-offset-4 decoration-line">
              {name}
            </span>
            <span className="mt-0.5 line-clamp-2 text-[13px] leading-[18px] text-ink-3">{line}</span>
          </span>
        </button>
        {right && <div className="flex shrink-0 items-center gap-4">{right}</div>}
      </div>
      <Drawer
        open={panel.open}
        onClose={panel.hide}
        width={480}
        title={
          <span className="flex items-center gap-2.5">
            {mark}
            {panelTitle ?? name}
          </span>
        }
        testId={`${testId}-panel`}
      >
        {(panelLine ?? (typeof line === 'string' ? line : undefined)) && (
          <p className="mb-4 text-[13.5px] leading-[1.5] text-ink-2">{panelLine ?? line}</p>
        )}
        {children}
      </Drawer>
    </>
  );
}

/**
 * What a panel holds, top to bottom: the line on what the app does, where it stands in full, the buttons for it,
 * anything else (a setup, a key field, its own settings), and at the foot the quiet ways to turn it off.
 */
export function PanelBody({
  line,
  status,
  actions,
  children,
  foot,
}: {
  line?: ReactNode;
  status?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  foot?: ReactNode;
}) {
  return (
    <div className="space-y-5 text-[13.5px] text-ink-2">
      {(line || status) && (
        <div className="space-y-1.5">
          {line && <p className="leading-[1.5]">{line}</p>}
          {status && <div>{status}</div>}
        </div>
      )}
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      {children}
      {foot && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-line-2 pt-3">{foot}</div>
      )}
    </div>
  );
}

/** A titled part of a panel (LinkedIn's warm-ups, the links in drafts): a small heading, then its rows. */
export function PanelSection({
  title,
  children,
  testId,
}: {
  title: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section className="border-t border-line-2 pt-4" data-testid={testId}>
      <h3 className="text-[13px] font-medium text-ink">{title}</h3>
      <div className="mt-1">{children}</div>
    </section>
  );
}

/** One setting in a panel: what it is (and a short note) on the left, its switch or field on the right. */
export function PanelRow({
  label,
  description,
  control,
  testId,
}: {
  label: ReactNode;
  description?: ReactNode;
  control: ReactNode;
  testId?: string;
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-2.5" data-testid={testId}>
      <div className="min-w-0">
        <div className="text-[13.5px] text-ink">{label}</div>
        {description && <div className="mt-0.5 text-[12.5px] leading-[1.5] text-ink-3">{description}</div>}
      </div>
      <div className="shrink-0 pt-0.5">{control}</div>
    </div>
  );
}

/** What the privacy line of an app says, small and last: what is read and what leaves. */
export function PanelNote({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <p className="text-[12.5px] leading-[1.5] text-ink-3" data-testid={testId}>
      {children}
    </p>
  );
}
