import { CircleHelp, X } from 'lucide-react';
import { useState } from 'react';
import { cx } from '../../ui';

/** Whether the legend has been shown once in this browser. */
const SEEN_KEY = 'orbit:map-legend-seen';

/** What the map's marks mean, in one line. */
export const MAP_LEGEND =
  'Closer to the middle is a closer tie. A coloured ring means they are in your pipeline. Photos are people you know.';

function seen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * The map's legend: open the first time the student sees the map, folded once they close it, and always one tap away
 * under the "?" beside the title.
 */
export function useMapLegend() {
  const [open, setOpen] = useState(() => !seen());
  const set = (next: boolean) => {
    setOpen(next);
    // opening it again is a look, not a first visit: only closing it is remembered
    if (!next)
      try {
        localStorage.setItem(SEEN_KEY, '1');
      } catch {
        // private mode: the legend shows again next visit, which is harmless
      }
  };
  return { open, toggle: () => set(!open), close: () => set(false) };
}

/** The "?" that opens the legend: a thumb-sized target on a touch screen. */
export function MapHelpButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      aria-controls="map-legend"
      aria-label="What the map shows"
      className={cx(
        'inline-flex h-7 w-7 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-canvas-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 pointer-coarse:h-11 pointer-coarse:w-11',
        open && 'bg-canvas-2 text-ink',
      )}
      data-testid="map-help"
    >
      <CircleHelp size={16} aria-hidden />
    </button>
  );
}

/** The legend line under the chips, with a way to put it away. */
export function MapLegend({ onClose }: { onClose: () => void }) {
  return (
    <div
      id="map-legend"
      className="flex w-full items-start gap-2 text-[12.5px] leading-snug text-ink-2"
      data-testid="map-legend"
    >
      <p className="min-w-0 flex-1 py-1">{MAP_LEGEND}</p>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close the legend"
        className="-mr-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-canvas-2 hover:text-ink pointer-coarse:h-11 pointer-coarse:w-11"
        data-testid="map-legend-close"
      >
        <X size={14} aria-hidden />
      </button>
    </div>
  );
}
