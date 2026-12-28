/**
 * Settings, Integrations, drawn like a phone's home screen: one tile per app, its logo with its name under it, a green
 * tick when it is connected and an amber mark when it needs the student. Pressing a tile that is not connected
 * connects it; any other tile opens the app's side panel, where everything else about it lives (where it stands in
 * full, Sync now, sign in again, its own settings, disconnect), one panel at a time.
 *
 * The page wraps its tiles in `<ConnectorPanels>`, which keeps which panel is open. A tile drawn on its own, as the
 * tests draw them, keeps its own panel.
 */
import { Check } from 'lucide-react';
import { createContext, type ReactNode, useContext, useMemo, useState } from 'react';
import { cx, Drawer, Spinner } from '../../ui';
import { MarkAsTile } from './markSize';
import { drawTile } from './TileMark';

export type ConnectorTone = 'good' | 'warn' | 'off';

/** Where a connected app stands, in a word or two: "Connected", "Signed out", "Off". */
export interface ConnectorState {
  tone: ConnectorTone;
  label: string;
}

interface Panels {
  open?: string;
  setOpen: (id: string | undefined) => void;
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
  const value = useMemo(() => ({ open, setOpen: onOpen }), [open, onOpen]);
  return <PanelsCtx.Provider value={value}>{children}</PanelsCtx.Provider>;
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

/** A word that acts, on the right of a setting or at the foot of a panel: Disconnect, Remove. */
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

/** "• Connected": a small dot and a word, green when all is well, amber when it needs someone. */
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
      {/* the word is always there: a colour alone says nothing to someone who cannot tell green from amber */}
      <span>{state.label}</span>
    </span>
  );
}

/** The mark on a tile's corner: a tick when all is well, amber when it needs the student. */
function Corner({ tone, busy }: { tone?: ConnectorTone; busy?: boolean }) {
  if (!busy && (!tone || tone === 'off')) return null;
  return (
    <span
      className={cx(
        'tile-badge absolute -right-[7px] -bottom-[7px] flex h-6 w-6 items-center justify-center rounded-full ring-[3px] ring-canvas',
        busy ? 'bg-white text-ink-2' : tone === 'good' ? 'bg-accent text-white' : 'bg-warn text-white',
      )}
      aria-hidden
    >
      {busy ? (
        <Spinner className="h-3.5 w-3.5 border-[1.5px]" />
      ) : tone === 'good' ? (
        <Check size={14} strokeWidth={2.5} />
      ) : (
        <span className="text-[14px] font-semibold leading-none">!</span>
      )}
    </span>
  );
}

/**
 * One app on the page. `state` is where a connected app stands; without it the tile connects (`onConnect`), or opens
 * the panel when there is nothing to connect or a choice to make first (`choose`). `busy` is what is under way.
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
  choose,
  panel,
  panelLine,
  children,
}: {
  testId: string;
  mark: ReactNode;
  name: string;
  /** what connecting it does, at the top of its panel */
  line?: string;
  state?: ConnectorState;
  busy?: string;
  /** why it cannot be connected here */
  unavailable?: ReactNode;
  onConnect?: () => void;
  /** there is more than one way to connect it: the panel shows them */
  choose?: boolean;
  panel: PanelControl;
  /** said in the panel instead of `line` */
  panelLine?: ReactNode;
  /** what the panel holds */
  children: ReactNode;
}) {
  const connects = !busy && !state && !unavailable && !choose && !!onConnect;
  const act = state ? 'manage' : connects ? 'connect' : 'open';
  return (
    <div className="flex justify-center" data-testid={testId}>
      <button
        type="button"
        onClick={connects ? onConnect : panel.show}
        aria-haspopup={connects ? undefined : 'dialog'}
        className="group flex w-[104px] flex-col items-center rounded-[17px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-4 focus-visible:ring-offset-canvas"
        data-testid={`${testId}-${act}`}
      >
        <span
          className={cx(
            'relative transition-transform duration-200 ease-out group-hover:-translate-y-0.5 group-active:translate-y-0 group-active:scale-[.97] motion-reduce:transform-none',
            !!unavailable && !state && 'opacity-45',
          )}
        >
          <MarkAsTile.Provider value={drawTile}>{mark}</MarkAsTile.Provider>
          <Corner tone={state?.tone} busy={!!busy} />
        </span>
        <span className="mt-[13px] text-center text-[14px] font-medium leading-5 text-ink">
          {connects && <span className="sr-only">Connect </span>}
          {name}
        </span>
        {/* the words behind the corner mark, for someone who cannot see it */}
        {busy ? (
          <span className="sr-only" role="status" data-testid={`${testId}-busy`}>
            {busy}
          </span>
        ) : state ? (
          <span className="sr-only" data-testid={`${testId}-state`}>
            {state.label}
          </span>
        ) : unavailable ? (
          <span className="sr-only">{unavailable}</span>
        ) : null}
      </button>
      <Drawer
        open={panel.open}
        onClose={panel.hide}
        width={480}
        title={
          <span className="flex items-center gap-2.5">
            {mark}
            {name}
          </span>
        }
        testId={`${testId}-panel`}
      >
        {(panelLine ?? line) && (
          <p className="mb-4 text-[14px] leading-[1.5] text-ink-2">{panelLine ?? line}</p>
        )}
        {children}
      </Drawer>
    </div>
  );
}

/** One group of tiles under its heading: five across, three on a phone. */
export function TileGroup({
  title,
  children,
  testId,
}: {
  title: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    // a copy of Orbit that offers none of these apps has no heading for them either
    <section className="has-[>div:empty]:hidden" data-testid={testId}>
      <h2 className="text-[15px] font-semibold leading-6 text-ink">{title}</h2>
      <div className="mt-5 grid grid-cols-3 gap-y-7 sm:grid-cols-[repeat(auto-fill,104px)] sm:gap-x-[60px]">
        {children}
      </div>
    </section>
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
