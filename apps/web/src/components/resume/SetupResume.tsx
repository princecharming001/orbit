/**
 * The resume on setup's About you: a blank page to drop it on (or press), which becomes the student's own once it is
 * read. Optional: Continue never waits on it.
 */
import type { ResumeProfile } from '@orbit/core';
import { ArrowUp, Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cx } from '../../ui';
import { ResumePage } from './ResumePage';
import { RESUME_ACCEPT, useResume } from './useResume';

/** A file dragged anywhere over the page is taken: the whole screen is the place to drop it. */
function usePageDrop(take: (f?: File) => void): boolean {
  const [over, setOver] = useState(false);
  const act = useRef(take);
  act.current = take;
  useEffect(() => {
    let away: ReturnType<typeof setTimeout>;
    const on = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      clearTimeout(away);
      if (e.type === 'dragover') setOver(true);
      else if (e.type === 'dragleave') away = setTimeout(() => setOver(false), 80);
      else {
        setOver(false);
        act.current(e.dataTransfer.files[0]);
      }
    };
    const kinds = ['dragover', 'dragleave', 'drop'] as const;
    for (const t of kinds) window.addEventListener(t, on);
    return () => {
      clearTimeout(away);
      for (const t of kinds) window.removeEventListener(t, on);
    };
  }, []);
  return over;
}

const WIDTH = 146;

export function SetupResume({ onSays }: { onSays: (says: ResumeProfile) => void }) {
  const r = useResume(onSays);
  const input = useRef<HTMLInputElement>(null);
  const over = usePageDrop((f) => void r.add(f));
  const has = !!r.resume && !r.reading;
  return (
    <div
      className="mb-7"
      data-testid="ob-resume"
      data-state={has ? 'read' : r.reading ? 'reading' : 'empty'}
      aria-busy={!!r.reading}
    >
      <input
        ref={input}
        type="file"
        accept={RESUME_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        data-testid="ob-resume-file"
        onChange={(e) => {
          void r.add(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <div className="relative mx-auto w-fit">
        <button
          type="button"
          onClick={() => input.current?.click()}
          aria-label={has ? 'Use another resume' : r.reading ? 'Reading your resume' : 'Drop your resume'}
          className={cx(
            'group relative block overflow-hidden rounded-[6px] bg-white shadow-[0_0_0_1px_rgba(20,18,15,0.07),0_2px_4px_rgba(20,18,15,0.04),0_18px_40px_-12px_rgba(20,18,15,0.18)] transition-transform duration-300 hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.96] active:duration-100 motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-ink/10',
            over && 'scale-[1.04] -rotate-1',
          )}
          style={{ width: WIDTH, height: Math.round(WIDTH * 1.294) }}
        >
          {has ? (
            <ResumePage file={r.file} text={r.resume?.text} width={WIDTH} />
          ) : r.reading ? (
            <span className="resume-reading absolute inset-0" />
          ) : (
            <span className="flex h-full flex-col items-center justify-center gap-3">
              <span
                className={cx(
                  'grid size-11 place-items-center rounded-full transition-colors',
                  over
                    ? 'bg-ink text-white'
                    : 'bg-canvas-2 text-ink group-active:bg-ink group-active:text-white',
                )}
              >
                <ArrowUp size={19} strokeWidth={1.8} aria-hidden />
              </span>
              <span className="text-[14px] font-medium text-ink">Drop your resume</span>
            </span>
          )}
        </button>
        {has ? (
          <span className="ob-rise absolute -bottom-2.5 -right-2.5 grid size-7 place-items-center rounded-full bg-good text-white shadow-[0_0_0_3px_white]">
            <Check size={15} strokeWidth={2.4} aria-hidden />
          </span>
        ) : null}
      </div>
      {r.error ? (
        <p role="alert" className="mt-4 text-center text-[13.5px] text-bad">
          {r.error}
        </p>
      ) : null}
    </div>
  );
}
