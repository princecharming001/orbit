/** The resume on the Goals page: the page itself beside what Orbit read, each line with a switch. */
import { Check, Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { setResumeFacetUsed } from '../../engine/resume';
import { cx, Modal, Spinner, useToast } from '../../ui';
import { RowMenu } from '../../ui/RowMenu';
import { CompanyLogo } from '../CompanyLogo';
import { GoalSection } from '../settings/GoalRings';
import { ResumePage } from './ResumePage';
import { highlights, RESUME_ACCEPT, useResume } from './useResume';

const edge =
  'overflow-hidden rounded-[5px] shadow-[0_0_0_1px_rgba(20,18,15,0.09),0_10px_24px_-10px_rgba(20,18,15,0.2)]';
/** the lines shown before "Show all" */
const FIRST = 5;

export function GoalsResume() {
  const r = useResume();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [seen, setSeen] = useState(false);
  const [all, setAll] = useState(false);
  const choose = () => input.current?.click();
  const remove = async () => {
    const undo = await r.remove();
    toast.push({ text: 'Resume removed.', action: { label: 'Undo', onClick: () => void undo() }, ttl: 7000 });
  };
  if (!r.ready) return null;
  const has = !!r.resume;
  const save = () => {
    if (!r.file) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([new Uint8Array(r.file.bytes)], { type: r.file.mimeType }));
    a.download = r.file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const menu = [
    { label: 'View', onSelect: () => setSeen(true) },
    { label: 'Replace', onSelect: choose },
    ...(r.file ? [{ label: 'Download', onSelect: save }] : []),
    { label: 'Remove', onSelect: () => void remove(), tone: 'bad' as const },
  ];
  const page = (width: number) => (
    <button
      type="button"
      onClick={() => setSeen(true)}
      aria-label="View your resume"
      className={cx(
        edge,
        'relative block shrink-0 transition-transform hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30',
      )}
      style={{ width, height: Math.round(width * 1.294) }}
    >
      {r.reading ? (
        <span className="resume-reading absolute inset-0 bg-white" />
      ) : (
        <ResumePage file={r.file} text={r.resume?.text} width={width} />
      )}
    </button>
  );
  const blank = (width: number) => (
    <button
      type="button"
      onClick={choose}
      aria-label="Add your resume"
      className={cx(
        edge,
        'relative grid shrink-0 place-items-center bg-white text-ink-3 transition-colors hover:text-ink',
      )}
      style={{ width, height: Math.round(width * 1.294) }}
    >
      {r.reading ? (
        <span className="resume-reading absolute inset-0" />
      ) : (
        <Plus size={20} strokeWidth={1.8} />
      )}
    </button>
  );
  const lines = highlights(r.facets);
  const body =
    has || r.reading ? (
      <div className="flex flex-col gap-7 sm:flex-row sm:items-start">
        <div className="shrink-0">{has ? page(148) : blank(148)}</div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="min-w-0 truncate text-[15px] font-medium text-ink">
              {r.reading ?? r.resume?.filename}
            </span>
            {r.reading ? (
              <Spinner />
            ) : (
              <RowMenu items={menu} label="Resume" align="left" testId="resume-menu" />
            )}
          </div>
          <ul className="mt-2">
            {r.reading
              ? null
              : (all ? lines : lines.slice(0, FIRST)).map((f) => (
                  <li key={f.id} className="border-b border-line-2 last:border-0">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={!f.excluded}
                      onClick={() => void setResumeFacetUsed(f.id, !!f.excluded)}
                      className={cx(
                        'flex w-full items-center gap-3 py-3 text-left transition-opacity',
                        f.excluded && 'opacity-40',
                      )}
                    >
                      <CompanyLogo name={f.organizationName ?? f.title} size={26} decorative />
                      <span className="min-w-0 flex-1 truncate text-[14px] text-ink">
                        {f.kind === 'project' ? f.title : (f.organizationName ?? f.title)}
                        {f.kind !== 'project' && f.organizationName && f.title ? (
                          <span className="text-ink-3"> {f.title}</span>
                        ) : null}
                      </span>
                      <span
                        className={cx(
                          'grid size-6 shrink-0 place-items-center rounded-full',
                          f.excluded ? 'shadow-[inset_0_0_0_1px_#dedad5]' : 'bg-accent text-white',
                        )}
                      >
                        {f.excluded ? null : <Check size={13} strokeWidth={2.4} aria-hidden />}
                      </span>
                    </button>
                  </li>
                ))}
          </ul>
          {!r.reading && !all && lines.length > FIRST ? (
            <button
              type="button"
              onClick={() => setAll(true)}
              className="mt-2 rounded-md py-1 text-[14px] text-ink-3 transition-colors hover:text-ink"
            >
              Show all {lines.length}
            </button>
          ) : null}
        </div>
      </div>
    ) : (
      <button
        type="button"
        onClick={choose}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void r.add(e.dataTransfer.files[0]);
        }}
        className="flex h-[132px] w-full max-w-[520px] items-center justify-center gap-2.5 rounded-[24px] bg-[#f4f3f0] text-[14px] font-medium text-ink-2 transition-colors hover:text-ink"
      >
        <Plus size={16} strokeWidth={2} /> Drop your resume
      </button>
    );
  return (
    <GoalSection title="Resume" id="resume" testId="goal-resume">
      <input
        ref={input}
        type="file"
        accept={RESUME_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        data-testid="goal-resume-file"
        onChange={(e) => {
          void r.add(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {body}
      {r.error ? (
        <p role="alert" className="mt-3 text-[13.5px] text-bad">
          {r.error}
        </p>
      ) : null}
      <Modal open={seen && has} onClose={() => setSeen(false)} title={r.resume?.filename} width={700}>
        <ResumePage file={r.file} text={r.resume?.text} width={Math.min(640, window.innerWidth - 80)} all />
      </Modal>
    </GoalSection>
  );
}
