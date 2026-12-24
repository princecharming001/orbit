/**
 * The student's own notes on a person: one running note, not a note per call. "Add a note" on a call in Chats, on the
 * timeline, or after a chat opens this note with the call's day as a heading at the end, so what was said on every
 * call lives in one place on the person, and drafts read it. Saved as it is typed (`people.notes`, which syncs).
 */
import { newId, type Person, type User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import { db } from '../../db/schema';
import { instant } from '../../engine/instant';
import { type CaptureInput, ingestNote, movedWords, refileNoteAsMention } from '../../engine/notes';
import { updatePersonDetails } from '../../engine/people';
import { finishPressed, keepPressed, type Pressed } from '../../engine/pressed';
import { useInstantKeys } from '../../state/useLive';
import { Button, Card, cx, useToast } from '../../ui';

const SAVE_AFTER_MS = 600;

/** "Nov 21 call", the heading a call's notes start under. */
export function callHeading(at: string, tz?: string): string {
  const d = new Date(at.length <= 10 ? `${at}T12:00:00` : at);
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: at.length <= 10 ? undefined : tz })} call`;
}

/** The note with a call's heading added at the end, once: a second "Add a note" for the same call adds nothing. */
export function withCallHeading(text: string, heading: string): string {
  if (text.split('\n').some((l) => l.trim() === heading)) return text;
  const body = text.replace(/\s+$/, '');
  return body ? `${body}\n\n${heading}\n` : `${heading}\n`;
}

/** The part of the note Orbit has not read yet: what follows what it read last time, or all of it after an edit. */
export function unreadPart(text: string, read: string): string {
  const t = text.trim();
  const r = read.trim();
  if (!r) return t;
  return t.startsWith(r) ? t.slice(r.length).trim() : t;
}

const readKey = (personId: string) => `personNote:read:${personId}`;

export function PersonNoteCard({
  user,
  person,
  focus,
  focusTick,
  tz,
}: {
  user: User;
  person: Pick<Person, 'id' | 'firstName' | 'displayName' | 'notes'>;
  /** opened from "Add a note": true, or the call's time (its day becomes a heading) */
  focus?: true | string;
  /** goes up each time "Add a note" is pressed, so pressing it again (the address already says so) still comes here */
  focusTick?: number;
  tz?: string;
}) {
  const first = person.firstName || person.displayName;
  const [text, setText] = useState(person.notes ?? '');
  const [saved, setSaved] = useState<'saving' | 'saved' | undefined>();
  const box = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const typed = useRef(false);
  const toast = useToast();
  // read by Orbit behind the page: saved as far as the student can tell from the press
  const reading = useInstantKeys().has(`note:read:${person.id}`);
  // what Orbit last read from this note, so "Save note" reads only what is new
  const read = useLiveQuery(
    async () => ((await db.kv.get(readKey(person.id)))?.value as string) ?? '',
    [person.id],
  );
  const fresh = read === undefined ? '' : unreadPart(text, read);
  // the call this note was opened for: what Orbit reads is dated to it
  const callAt = typeof focus === 'string' ? focus : undefined;
  const learn = () =>
    instant({
      key: `note:read:${person.id}`,
      apply: () => {
        if (fresh) toast.push({ text: 'Saved.', tone: 'good', about, ttl: 7000 });
      },
      run: readNote,
      failed: '',
      onFail: (why) =>
        toast.push({
          text: `Your note on ${first} is kept, but Orbit could not read it. ${why}`,
          tone: 'bad',
          about,
          action: { label: 'Retry', onClick: () => void learn() },
        }),
    });
  const about = `note:${person.id}`;
  const readNote = async () => {
    const part = fresh;
    if (!part) return;
    const input: CaptureInput = {
      text: part,
      source: 'manual',
      personIds: [person.id],
      // a note opened for a call is about a call that happened; any other note records only what it says
      // (engine/notes.ts, THE RULE)
      ...(callAt ? { talked: true } : {}),
      ...(callAt && !Number.isNaN(Date.parse(callAt)) ? { occurredAt: new Date(callAt).toISOString() } : {}),
    };
    // kept until Orbit has read it, so a page closed in the middle finishes it at the next start
    const press: Pressed = {
      kind: 'note',
      id: newId('n'),
      userId: user.id,
      at: new Date().toISOString(),
      who: first,
      input,
      running: { personId: person.id, key: readKey(person.id), text: text.trim() },
    };
    await Promise.all([keepPressed(press), updatePersonDetails(person.id, { notes: text })]);
    const stageOf = async () =>
      (await db.chats.where('personId').equals(person.id).toArray()).sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      )[0]?.stage;
    const before = await stageOf();
    // Orbit reads the new part the way it reads any note (facts, promises, the chat moved on, a thank-you), and
    // keeps it with the person: the student only ever sees this one note
    const n = await finishPressed(press, async () => {
      const read = await ingestNote(user, { ...input, id: press.id });
      await db.kv.put({ key: readKey(person.id), value: text.trim() });
      return read;
    });
    const [facts, thanks] = await Promise.all([
      db.facts
        .where('personId')
        .equals(person.id)
        .filter((f) => f.sourceId === n.id)
        .count(),
      db.suggestions
        .where('personId')
        .equals(person.id)
        .filter((x) => x.userId === user.id && x.status === 'pending' && x.kind === 'thank_you')
        .first(),
    ]);
    const moved = movedWords(first, before, await stageOf());
    toast.push({
      text: `Saved.${facts ? ` Orbit noted ${facts} thing${facts === 1 ? '' : 's'} to remember.` : ''}${moved}${thanks ? ' Your thank-you draft is at the top of the page.' : ''}`,
      tone: 'good',
      about,
      // a note that moved the chat on says so, and can be taken back to a plain note
      ...(moved
        ? {
            action: {
              label: 'Undo',
              onClick: () =>
                void refileNoteAsMention(user, n.id).then(
                  (ok) => ok && toast.push({ text: 'Kept as a note only.', tone: 'good' }),
                ),
            },
            ttl: 10_000,
          }
        : { ttl: 7000 }),
    });
  };

  // another device or a sync changed the note while the student is not typing here: show it
  useEffect(() => {
    if (!typed.current) setText(person.notes ?? '');
  }, [person.notes]);

  // opened to add a note: the call's heading at the end, the caret after it
  useEffect(() => {
    if (!focus) return;
    const next =
      typeof focus === 'string' ? withCallHeading(person.notes ?? '', callHeading(focus, tz)) : text;
    if (next !== text) {
      setText(next);
      save(next);
    }
    requestAnimationFrame(() => {
      const el = box.current;
      if (!el) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.focus();
      el.setSelectionRange(next.length, next.length);
    });
    // only when the page is opened to add a note
  }, [focus, focusTick]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const save = (value: string) => {
    clearTimeout(timer.current);
    setSaved('saving');
    timer.current = setTimeout(() => {
      void updatePersonDetails(person.id, { notes: value }).then(() => {
        typed.current = false;
        setSaved('saved');
      });
    }, SAVE_AFTER_MS);
  };

  // grows with what is written, up to a point
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    // the border sits outside scrollHeight: without it the box comes up a hair short and shows a scrollbar
    el.style.height = `${Math.min(el.scrollHeight + el.offsetHeight - el.clientHeight, 420)}px`;
  }, [text]);

  return (
    <Card data-testid="person-note">
      <div className="flex items-baseline justify-between gap-2 mb-2">
        <span className="font-medium">Notes</span>
        <span className="text-[12px] text-ink-3" aria-live="polite" data-testid="person-note-status">
          {saved === 'saving' ? 'Saving' : saved === 'saved' ? 'Saved' : ''}
        </span>
      </div>
      <textarea
        ref={box}
        value={text}
        onChange={(e) => {
          typed.current = true;
          setText(e.target.value);
          save(e.target.value);
        }}
        rows={3}
        placeholder={`What you talked about with ${first}, what they offered, what to do next.`}
        title={`Only you see this, and Orbit uses it when it drafts to ${first}.`}
        className={cx(
          // its own box, so what is written does not run into the page around it
          'block min-h-[96px] w-full resize-none rounded-[10px] border border-line bg-canvas px-3.5 py-3 text-[13.5px] leading-relaxed text-ink placeholder:text-ink-3',
          'transition-[border-color,box-shadow] duration-150 hover:border-[#d6d3cf] focus:border-[#8f8a83] focus:outline-none focus:ring-4 focus:ring-ink/[0.05]',
        )}
        aria-label={`Your notes on ${first}`}
        data-testid="person-note-text"
      />
      {fresh && !reading && (
        <div className="mt-2 flex items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            onClick={() => void learn()}
            title="Orbit picks out what to remember from the note."
            data-testid="person-note-done"
          >
            Save note
          </Button>
        </div>
      )}
    </Card>
  );
}
