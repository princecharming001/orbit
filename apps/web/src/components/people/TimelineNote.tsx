/**
 * A note the student saved, as a row on the person's Timeline (audit V-1): its words, when it was written, Edit and
 * Delete. Delete says what happened and has Undo. A note that only mentions someone (and so makes no meeting) shows
 * here too: it is the one place the student can read, change or remove it.
 */
import type { User } from '@orbit/core';
import { useState } from 'react';
import { deleteNote, editNoteText, restoreDeletedNote, restoreNoteText } from '../../engine/notes';
import { Button, cx, Textarea, useToast } from '../../ui';

const TEXT_BUTTON =
  'inline-flex items-center rounded-[6px] px-1.5 -mx-1.5 text-ink-3 hover:text-ink hover:underline underline-offset-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 max-sm:min-h-11 max-sm:px-2';

export function TimelineNote({
  user,
  noteId,
  text,
  when,
  icon,
}: {
  user: User;
  noteId: string;
  text: string;
  /** the time, as the other rows say it */
  when: string;
  icon: string;
}) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const body = draft.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      const before = await editNoteText(user, noteId, body);
      setEditing(false);
      if (before && before.rawText.trim() !== body)
        toast.push({
          text: 'Note changed.',
          tone: 'good',
          action: { label: 'Undo', onClick: () => void restoreNoteText(user, before) },
          ttl: 8000,
        });
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const gone = await deleteNote(user, noteId);
      if (gone)
        toast.push({
          text: 'Note deleted.',
          action: { label: 'Undo', onClick: () => void restoreDeletedNote(user, gone) },
          ttl: 8000,
        });
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="pl-5" data-testid="timeline-note" data-note-id={noteId}>
      <span className="absolute -left-[9px] w-[18px] h-[18px] rounded-full bg-canvas border border-line text-[10px] inline-flex items-center justify-center text-ink-3">
        {icon}
      </span>
      {editing ? (
        <div className="space-y-2">
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={4}
            aria-label="Edit note"
            data-testid="timeline-note-text"
            autoFocus
          />
          <div className="flex items-center gap-2">
            <Button size="sm" variant="primary" onClick={() => void save()} disabled={!draft.trim() || busy}>
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setDraft(text);
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="text-[13.5px] whitespace-pre-line break-words" data-testid="timeline-note-body">
            <span className="text-ink-3">Note: </span>
            {text}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 text-[12px] text-ink-3">
            <span>{when}</span>
            <button
              type="button"
              className={cx(TEXT_BUTTON)}
              onClick={() => {
                setDraft(text);
                setEditing(true);
              }}
              data-testid="timeline-note-edit"
            >
              Edit
            </button>
            <button
              type="button"
              className={cx(TEXT_BUTTON)}
              onClick={() => void remove()}
              disabled={busy}
              data-testid="timeline-note-delete"
            >
              Delete
            </button>
          </div>
        </>
      )}
    </li>
  );
}

/** Notes the student typed, for one person's Timeline: not a notetaker's (About lists those), not text already in their one Notes box. */
export function ownNoteEntries(
  notes: { id: string; source: string; occurredAt: string; rawText: string; matchStatus: string }[],
  running: string | undefined,
  icon: string,
): { at: string; text: string; icon: string; kind: string; noteId: string }[] {
  const box = (running ?? '').replace(/\s+/g, ' ');
  return notes
    .filter((n) => n.source === 'manual' && n.matchStatus !== 'rejected' && n.rawText.trim())
    .filter((n) => !box.includes(n.rawText.replace(/\s+/g, ' ').trim()))
    .map((n) => ({ at: n.occurredAt, text: n.rawText.trim(), icon, kind: 'note_text', noteId: n.id }));
}
