/**
 * The student's own resume as it looks: its pages drawn from the kept PDF. A resume Orbit has only as text (a Word
 * file) is shown as a plain page of its words.
 */
import type { StoredFile } from '@orbit/core';
import { useEffect, useRef, useState } from 'react';
import { cx } from '../../ui';

const isPdf = (f?: StoredFile) => !!f && (f.mimeType === 'application/pdf' || /\.pdf$/i.test(f.name));

async function openPdf(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  // the reader takes the bytes it is given for itself, so it gets its own copy
  return pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
}

export function ResumePage({
  file,
  text,
  width,
  all,
  className,
}: {
  file?: StoredFile;
  text?: string;
  width: number;
  /** every page, one under the other; the first alone otherwise */
  all?: boolean;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const pdf = isPdf(file) && !failed;
  const id = file?.id;
  useEffect(() => {
    const box = host.current;
    if (!pdf || !box || !file) return;
    let gone = false;
    void (async () => {
      const doc = await openPdf(file.bytes);
      const pages: HTMLCanvasElement[] = [];
      for (let i = 1; i <= (all ? doc.numPages : 1); i++) {
        const page = await doc.getPage(i);
        const view = page.getViewport({ scale: (width / page.getViewport({ scale: 1 }).width) * 2 });
        const canvas = document.createElement('canvas');
        canvas.width = view.width;
        canvas.height = view.height;
        canvas.style.cssText = `display:block;width:${width}px;height:auto${i > 1 ? ';margin-top:16px' : ''}`;
        await page.render({ canvasContext: canvas.getContext('2d')!, viewport: view }).promise;
        pages.push(canvas);
      }
      if (!gone) box.replaceChildren(...pages);
    })().catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
    };
    // the file is its id
  }, [pdf, id, width, all]);
  return (
    <div
      className={cx('overflow-hidden bg-white', className)}
      style={{ width, minHeight: width * 1.294 }}
      role="img"
      aria-label={file ? `${file.name}, first page` : 'Your resume'}
    >
      {pdf ? (
        <div ref={host} />
      ) : (
        <div
          className="whitespace-pre-wrap text-ink-2"
          style={{
            padding: width * 0.09,
            fontSize: width * 0.0175,
            lineHeight: 1.5,
            height: all ? undefined : width * 1.294,
          }}
        >
          {text}
        </div>
      )}
    </div>
  );
}
