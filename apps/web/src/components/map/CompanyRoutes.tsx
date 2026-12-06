/**
 * Small parts of the Map's company panel: a section's heading with its count, and the quiet link that opens the rest
 * of a list. The routes into a company are "Best ways in" (BestWaysIn.tsx), at the top of the panel.
 */

/** The quiet link under a list that opens the rest of it. */
export const SHOW_ALL =
  'mt-2 block text-[12px] leading-[16px] text-ink underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink';

/** A section's name in the company panel, with how many are in it. */
export function PanelLabel({ title, count, note }: { title: string; count?: number; note?: string }) {
  return (
    <div className="mb-1.5 flex items-baseline gap-1.5 text-[12.5px] leading-[18px]">
      <span className="font-medium text-ink-2">{title}</span>
      {count !== undefined && <span className="text-ink-3 tabular">{count}</span>}
      {note && (
        <span className="text-ink-3" data-testid="panel-label-note">
          {note}
        </span>
      )}
    </div>
  );
}
