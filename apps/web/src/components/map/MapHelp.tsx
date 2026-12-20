import { X } from 'lucide-react';
import { useState } from 'react';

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
 * The map's legend: open the first time the student sees the map, and gone for good once they close it. Nothing in
 * the header brings it back: it is a one-time hint, not a control.
 */
export function useMapLegend() {
  const [open, setOpen] = useState(() => !seen());
  const close = () => {
    setOpen(false);
    try {
      localStorage.setItem(SEEN_KEY, '1');
    } catch {
      // private mode: the legend shows again next visit, which is harmless
    }
  };
  return { open, close };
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
