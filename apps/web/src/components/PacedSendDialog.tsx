/**
 * The pop-up before Send to many's one click on LinkedIn: how many go, that they go one at a time a minute or two
 * apart (all at once can look automated to LinkedIn), when the first and the last go, what rolls to the next morning
 * under the daily limit, and a thin timeline of the days. "Send them" approves every message listed; "Not now" changes
 * nothing.
 */
import { useMemo } from 'react';
import { paceWords } from '../engine/linkedinPace';
import { Button, Modal } from '../ui';

/** Dots shown for a day before the rest are a number. */
const MAX_DOTS = 16;

export function PacedSendDialog({
  open,
  plan,
  now,
  zone,
  server,
  busy,
  note,
  onConfirm,
  onClose,
}: {
  open: boolean;
  plan: { at: Date; invite?: boolean }[];
  now: Date;
  zone: string;
  /** an account: the server sends them, so the tab can close */
  server: boolean;
  busy?: boolean;
  /** one more line first: the batch is above the student's own goal for the week */
  note?: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const words = useMemo(() => paceWords(plan, { now, zone, server }), [plan, now, zone, server]);
  return (
    <Modal open={open} onClose={onClose} title={words.title} width={460}>
      <div className="space-y-3 text-[13.5px] leading-relaxed text-ink-2" data-testid="paced-dialog">
        {note && <p data-testid="paced-note">{note}</p>}
        {words.lines.map((l) => (
          <p key={l} data-testid="paced-line">
            {l}
          </p>
        ))}
        {words.days.length > 0 && (
          <ul className="space-y-1.5 rounded-[8px] bg-canvas-2/60 px-3 py-2.5" data-testid="paced-timeline">
            {words.days.map((d) => (
              <li key={d.key} className="flex items-center gap-3 text-[12.5px]" data-testid="paced-day">
                <span className="w-[4.5rem] shrink-0 font-medium text-ink">{d.label}</span>
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-[3px]" aria-hidden>
                  {Array.from({ length: Math.min(d.count, MAX_DOTS) }, (_, i) => (
                    <span key={i} className="h-1.5 w-1.5 rounded-full bg-ink-3/70" />
                  ))}
                  {d.count > MAX_DOTS && <span className="ml-1 text-ink-3">+{d.count - MAX_DOTS}</span>}
                </span>
                <span className="shrink-0 tabular text-ink-3">
                  {d.count} · {d.range}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose} data-testid="paced-not-now">
            Not now
          </Button>
          <Button variant="primary" onClick={onConfirm} loading={busy} data-testid="paced-send">
            Send them
          </Button>
        </div>
      </div>
    </Modal>
  );
}
