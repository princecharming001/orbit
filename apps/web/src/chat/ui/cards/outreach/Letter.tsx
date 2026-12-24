/** A message as plain text the student can change where it stands: no box, saved as they leave a field. */
import type { OutboundMessage } from '@orbit/core';
import { useEffect, useRef, useState } from 'react';
import { saveBatchEdit } from '../../../../engine/batch';
import { cx } from '../../../../ui';
import { Grow } from './parts';

export const wordsOf = (d: OutboundMessage): string => d.bodyFinal ?? d.bodyDraft;

export function Letter({
  batchId,
  draft,
  name,
  busy,
}: {
  batchId: string;
  draft: OutboundMessage;
  name: string;
  /** Orbit is writing it again: what is there fades back, and takes no typing */
  busy?: boolean;
}) {
  const [t, setT] = useState({ subject: draft.subject ?? '', body: wordsOf(draft) });
  const saved = useRef(t);
  const now = useRef(t);
  now.current = t;
  useEffect(() => {
    const next = { subject: draft.subject ?? '', body: wordsOf(draft) };
    // written again elsewhere: shown, unless the student has typed something that is not saved yet
    if (now.current.subject === saved.current.subject && now.current.body === saved.current.body) setT(next);
    saved.current = next;
  }, [draft]);
  const save = () => {
    const at = now.current;
    if (busy || (at.subject === saved.current.subject && at.body === saved.current.body)) return;
    const changes = {
      ...(at.body !== saved.current.body ? { body: at.body } : {}),
      ...(at.subject !== saved.current.subject ? { subject: at.subject } : {}),
    };
    saved.current = at;
    void saveBatchEdit(batchId, draft.id, changes);
  };
  // left without leaving the field first (another tab, another step): still theirs
  const keep = useRef(save);
  keep.current = save;
  useEffect(() => () => keep.current(), []);
  return (
    <div
      className={cx('text-[14px] leading-[1.6] transition-opacity duration-300', busy && 'opacity-40')}
      aria-busy={busy || undefined}
      data-testid="outreach-letter"
    >
      {draft.channel !== 'linkedin' && (
        <Grow
          value={t.subject}
          readOnly={busy}
          onChange={(e) => setT({ ...t, subject: e.target.value.replace(/\n/g, ' ') })}
          onBlur={save}
          placeholder="Subject"
          aria-label={`Subject for ${name}`}
          className="mb-3 text-[15px] font-semibold"
          data-testid="outreach-subject"
        />
      )}
      <Grow
        value={t.body}
        readOnly={busy}
        onChange={(e) => setT({ ...t, body: e.target.value })}
        onBlur={save}
        aria-label={`Message to ${name}`}
        className="max-w-[620px]"
        data-testid="outreach-body"
      />
    </div>
  );
}
