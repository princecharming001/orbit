import { newId } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AddPersonDialog } from '../components/AddPerson';
import { chatTimeLabel } from '../components/ScheduleChat';
import { usePeople } from '../db/rows';
import { db } from '../db/schema';
import { whyFailed } from '../engine/instant';
import { giveNoteBack, readNoteDraft, writeNoteDraft } from '../engine/noteDraft';
import {
  ingestNote,
  movedWords,
  namedPeopleLabel,
  previewNoteMatch,
  refileNoteAsMention,
  rematchNote,
  STAGES_BEFORE_TALK,
} from '../engine/notes';
import { finishPressed, keepPressed, type Pressed } from '../engine/pressed';
import { useSession } from '../state/session';
import { Button, Input, Label, PageHeader, Select, Textarea, useToast } from '../ui';

/** A Date as the value of a datetime-local input, in the browser's time zone. */
const localInput = (d: Date) =>
  new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function NotesNew() {
  const { user, userId } = useSession();
  const nav = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const noteId = params.get('note') ?? undefined;
  const presetPerson = params.get('person') ?? undefined;
  // a half-typed note is kept on this device as it is typed, so leaving the page (a stray tap on the nav) loses nothing
  const [text, setTextState] = useState(readNoteDraft);
  const [restored, setRestored] = useState(() => !!readNoteDraft().trim());
  const setText = (t: string) => {
    setTextState(t);
    setRestored(false);
    writeNoteDraft(t);
  };
  const [personId, setPersonId] = useState<string>(presetPerson ?? '');
  const [whenManual, setWhenManual] = useState<string | undefined>();
  const [source, setSource] = useState<'manual' | 'wispr_capture' | 'granola_email' | 'upload'>('manual');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const everyone = usePeople(userId ?? undefined);
  const people = useMemo(() => everyone?.list.filter((p) => p.isHuman && !p.hiddenAt) ?? [], [everyone]);
  const existing = useLiveQuery(() => (noteId ? db.notes.get(noteId) : undefined), [noteId]);
  // people the note mentions, from the match card: offered first
  const matchCard = useLiveQuery(
    () => (noteId ? db.suggestions.where('dedupeKey').equals(`note:${noteId}`).first() : undefined),
    [noteId],
  );
  const candidateIds = useMemo(
    () => [
      ...new Set([
        ...(existing?.personIds ?? []),
        ...((matchCard?.payload.candidatePersonIds as string[] | undefined) ?? []),
      ]),
    ],
    [existing, matchCard],
  );
  // chats on the calendar that started in the last three days, most recent first
  const recentEvents =
    useLiveQuery(
      () =>
        userId
          ? db.events
              .where('startAt')
              .aboveOrEqual(new Date(Date.now() - 4 * 86_400_000).toISOString())
              .filter(
                (e) =>
                  e.userId === userId &&
                  e.status !== 'cancelled' &&
                  e.attendeePersonIds.length > 0 &&
                  new Date(e.startAt).getTime() <= Date.now() &&
                  Date.now() - new Date(e.startAt).getTime() < 3 * 86_400_000,
              )
              .toArray()
              .then((es) => es.sort((a, b) => b.startAt.localeCompare(a.startAt)))
          : [],
      [userId],
    ) ?? [];
  const recentEvent = recentEvents.find((e) => Date.now() - new Date(e.endAt).getTime() < 6 * 3_600_000);
  // the picker is never filled in behind the student's back: "Let Orbit figure it out" stays chosen, and the line
  // under it says who Orbit will file the note with (a name in the note, or the chat on the calendar that just ended)
  // only a one-on-one says who on its own: a note after a meeting of several people goes with the one it names
  const calendarPerson =
    recentEvent?.attendeePersonIds.length === 1
      ? people.find((p) => p.id === recentEvent.attendeePersonIds[0])
      : undefined;
  const recentPeople = useMemo(
    () => people.filter((p) => recentEvents.some((e) => e.attendeePersonIds.includes(p.id))),
    [people, recentEvents],
  );
  // matching a saved note: start from Orbit's guess, if it made one
  useEffect(() => {
    if (existing && existing.personIds.length === 1 && !presetPerson) setPersonId(existing.personIds[0]!);
  }, [existing, presetPerson]);
  const [filter, setFilter] = useState('');
  // the "who was this with?" step after saving starts from a clean list
  useEffect(() => setFilter(''), [noteId]);
  const sorted = useMemo(
    () => people.slice().sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [people],
  );
  const mentioned = sorted.filter((p) => candidateIds.includes(p.id));
  const q = filter.trim().toLowerCase();
  const rest = sorted.filter(
    (p) =>
      !candidateIds.includes(p.id) &&
      (!q ||
        p.id === personId ||
        `${p.displayName} ${p.currentOrganizationRaw ?? ''}`.toLowerCase().includes(q)),
  );
  // typing a name that leaves exactly one person picks them (the student thinks they chose them); the pick is undone
  // when the filter no longer points at one person, unless the student chose from the list since
  const matches = [...mentioned, ...rest].filter(
    (p) => q && `${p.displayName} ${p.currentOrganizationRaw ?? ''}`.toLowerCase().includes(q),
  );
  const autoPicked = useRef<string | undefined>(undefined);
  const onlyMatch = matches.length === 1 ? matches[0]!.id : undefined;
  useEffect(() => {
    if (onlyMatch) {
      if (!personId || personId === autoPicked.current) {
        autoPicked.current = onlyMatch;
        setPersonId(onlyMatch);
      }
    } else if (autoPicked.current && personId === autoPicked.current) {
      autoPicked.current = undefined;
      setPersonId('');
    }
  }, [onlyMatch]);
  const person = people.find((p) => p.id === personId);
  const preview = useMemo(
    () =>
      !existing && !personId && user
        ? previewNoteMatch(text, people, user, calendarPerson, recentPeople)
        : undefined,
    [existing, personId, user, text, people, calendarPerson, recentPeople],
  );
  // who the note will be filed with, and their chat on the calendar in the last few days: the note is dated to it
  // (unless the student set a time), so it adds to that chat instead of logging a second one at "now"
  const filedWith = personId || (preview?.kind === 'person' ? preview.person.id : '');
  const filedPerson = person ?? (preview?.kind === 'person' ? preview.person : undefined);
  const chatEvent = existing
    ? undefined
    : filedWith
      ? recentEvents.find((e) => e.attendeePersonIds.includes(filedWith))
      : recentEvent;
  const [nowInput] = useState(() => localInput(new Date()));
  const when = whenManual ?? (chatEvent ? localInput(new Date(chatEvent.startAt)) : nowInput);
  // a chat booked with them after the note's time: the note is saved to their page, the chat stays booked
  const bookedLater = useLiveQuery(
    () =>
      userId && filedWith
        ? db.events
            .where('attendeePersonIds')
            .equals(filedWith)
            .filter(
              (e) =>
                e.userId === userId &&
                e.status !== 'cancelled' &&
                new Date(e.startAt).getTime() > new Date(when).getTime() + 15 * 60_000,
            )
            .first()
        : undefined,
    [userId, filedWith, when],
  );

  if (!user) return null;
  // Undo for a note that moved a chat: it becomes a plain note on the person's page (what it said stays)
  const takeBack = async (id: string) => {
    if (await refileNoteAsMention(user, id)) toast.push({ text: 'Kept as a note only.', tone: 'good' });
  };
  // "We talked" on a note that only mentioned someone: it becomes the conversation, and the chat moves on, with Undo
  const talked = async (noteId: string, pid: string) => {
    const stageOf = async () =>
      (await db.chats.where('personId').equals(pid).toArray()).sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      )[0]?.stage;
    const before = await stageOf();
    await rematchNote(user, noteId, pid, new Date(), { talked: true });
    const first = people.find((p) => p.id === pid)?.firstName ?? 'them';
    const moved = movedWords(first, before, await stageOf());
    toast.push({
      text: `Counted as a talk with ${first}.${moved}`,
      tone: 'good',
      action: { label: 'Undo', onClick: () => void takeBack(noteId) },
      ttl: 10_000,
    });
  };
  const save = async () => {
    setBusy(true);
    try {
      const stageOf = async (pid?: string) =>
        pid
          ? (await db.chats.where('personId').equals(pid).toArray()).sort((a, b) =>
              b.updatedAt.localeCompare(a.updatedAt),
            )[0]?.stage
          : undefined;
      if (existing) {
        const stageBefore = await stageOf(personId || undefined);
        await rematchNote(user, existing.id, personId || undefined);
        const who = people.find((p) => p.id === personId);
        const stageAfter = await stageOf(personId || undefined);
        // filed to nobody: the student stays on the note (Drafts has nothing about it), and the toast says so
        toast.push({
          text: who
            ? `Saved for ${who.displayName}.${movedWords(who.firstName, stageBefore, stageAfter)}`
            : 'Saved without a person. Pick who it was with here whenever you know.',
          tone: 'good',
          about: `note:${existing.id}`,
          // a note that moved a chat can be taken back to a plain note
          ...(who && stageAfter !== stageBefore
            ? { action: { label: 'Undo', onClick: () => void takeBack(existing.id) }, ttl: 10_000 }
            : {}),
        });
        if (personId) nav(`/people/${personId}?tab=timeline`);
        return;
      }
      // who the note is filed with: the person picked, or the one person the note names (the button says who)
      const guessed = filedWith || undefined;
      const before = await stageOf(guessed);
      const about = `note:new:${Date.now()}`;
      const said = text;
      const input = {
        text: said,
        source,
        personIds: guessed ? [guessed] : undefined,
        occurredAt: new Date(when).toISOString(),
      };
      let press: Pressed | undefined;
      if (guessed) {
        // filed with someone: saved as far as the student can tell, and on to their page. Reading it takes Orbit a few
        // seconds and goes on behind; what it found takes the toast's place. It is kept until then, so a page closed in
        // the middle finishes it at the next start.
        const who = people.find((p) => p.id === guessed);
        const name = who?.displayName;
        press = {
          kind: 'note',
          id: newId('n'),
          userId: user.id,
          at: new Date().toISOString(),
          who: who?.firstName,
          input,
        };
        await keepPressed(press);
        writeNoteDraft('');
        toast.push({ text: `Saved${name ? ` for ${name}` : ''}.`, tone: 'good', about, ttl: 8000 });
        nav(`/people/${guessed}?tab=timeline`);
      }
      let n: Awaited<ReturnType<typeof ingestNote>>;
      try {
        const id = press?.id;
        n = press
          ? await finishPressed(press, () => ingestNote(user, { ...input, id }))
          : await ingestNote(user, input);
      } catch (e) {
        // its words go back to this page
        if (press) giveNoteBack(said);
        toast.push({
          text: `Your note was not saved. ${whyFailed(e)}`,
          tone: 'bad',
          about,
          sticky: true,
          ...(guessed
            ? { action: { label: 'Open the note', onClick: () => nav(`/notes/new?person=${guessed}`) } }
            : {}),
        });
        return;
      }
      // one filed with someone left the page at the press; a new one started since keeps its words
      if (!press) writeNoteDraft('');
      if (n.matchStatus === 'unmatched') {
        // Orbit is not sure who it was with: ask now, on the note itself
        toast.push({
          text: n.personIds.length ? 'Saved. Check who this was with.' : 'Saved. Who was this with?',
          tone: 'good',
        });
        nav(`/notes/new?note=${n.id}`);
        return;
      }
      // say what Orbit took from the note, and where the thank-you it drafted is
      const [facts, promises] = await Promise.all([
        db.facts
          .where('personId')
          .anyOf(n.personIds)
          .filter((f) => f.sourceId === n.id)
          .count(),
        db.actionItems
          .where('userId')
          .equals(user.id)
          .filter((a) => a.sourceId === n.id)
          .count(),
      ]);
      const thanks = n.personIds[0]
        ? await db.suggestions
            .where('personId')
            .equals(n.personIds[0])
            .filter((x) => x.userId === user.id && x.status === 'pending' && x.kind === 'thank_you')
            .first()
        : undefined;
      const found = [
        facts ? `${facts} thing${facts === 1 ? '' : 's'} to remember` : '',
        promises ? `${promises} promise${promises === 1 ? '' : 's'} you made` : '',
      ].filter(Boolean);
      const who = people.find((p) => p.id === n.personIds[0]);
      const after = await stageOf(n.personIds[0]);
      const moved = who ? movedWords(who.firstName, before, after) : '';
      // a note that only mentions someone who has a chat still open moves nothing: it asks whether they talked
      const askTalked =
        !!who && n.noteKind === 'mention' && !moved && !!after && STAGES_BEFORE_TALK.has(after);
      toast.push({
        text: `Saved${who ? ` for ${who.displayName}` : ''}.${found.length ? ` Orbit noted ${found.join(' and ')}.` : ''}${moved}${thanks ? ' Your thank-you draft is at the top of the page.' : ''}${n.personIds[0] ? '' : ' It is not filed to anyone yet: pick who it was with here.'}${who && n.noteKind === 'mention' ? ' It is on their timeline.' : ''}${askTalked ? ' Did you two talk?' : ''}`,
        tone: 'good',
        about,
        // a note that moved a chat on is said in the toast, and can be taken back to a plain note
        ...(moved
          ? { action: { label: 'Undo', onClick: () => void takeBack(n.id) }, ttl: 10_000 }
          : askTalked
            ? { action: { label: 'We talked', onClick: () => void talked(n.id, who.id) }, ttl: 10_000 }
            : { ttl: 8000 }),
      });
      // the person page shows the thank-you draft at its top, so the student lands on it; a note filed to nobody
      // stays open here, where who it was with can be picked
      if (guessed) return;
      if (n.personIds[0])
        nav(`/people/${n.personIds[0]}${facts && !thanks ? '?tab=facts' : '?tab=timeline'}`);
      else nav(`/notes/new?note=${n.id}`, { replace: true });
    } finally {
      setBusy(false);
    }
  };
  const nameOf = (id: string) => people.find((p) => p.id === id)?.firstName ?? 'them';
  const onFile = async (f: File) => {
    const t = await f.text();
    setText(t);
    setSource('upload');
  };
  return (
    <div className="max-w-[760px]">
      <PageHeader title={existing ? 'Who was this note with?' : 'Add a note'} subtitle={existing?.title} />
      <div className="space-y-5">
        {existing ? (
          <div className="rounded-lg bg-canvas-2 p-3 text-[13px] whitespace-pre-line max-h-64 overflow-y-auto">
            {existing.rawText.slice(0, 2000)}
          </div>
        ) : (
          <div>
            {/* the box's name for a screen reader: the placeholder is an example, and goes away as they type */}
            <label htmlFor="capture-text" className="sr-only">
              Your note
            </label>
            <Textarea
              id="capture-text"
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={12}
              placeholder={
                'e.g. Priya leads payments onboarding. She recommended one concrete project story for interviews. They are hiring interns in January. She offered to refer me. I will send my resume by Friday.'
              }
              data-testid="capture-text"
            />
            <div className="flex flex-wrap items-center gap-3 mt-2 text-[12px] text-ink-3">
              {restored && text.trim() && (
                <span data-testid="capture-draft-hint">
                  Your unsaved note from before. Orbit keeps it on this device until you save it.
                </span>
              )}
              {text.trim() && (
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-ink"
                  onClick={() => {
                    if (window.confirm('Clear this note? What you typed is deleted.')) setText('');
                  }}
                  data-testid="capture-clear"
                >
                  Clear
                </button>
              )}
              <label className="ml-auto cursor-pointer underline underline-offset-2 rounded focus-within:ring-2 focus-within:ring-accent/40">
                Upload .txt / .md
                <input
                  type="file"
                  accept=".txt,.md,.markdown"
                  className="sr-only"
                  onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])}
                />
              </label>
            </div>
          </div>
        )}
        <div className="grid @[40rem]:grid-cols-3 gap-3">
          <div className="@[40rem]:col-span-2">
            <Label htmlFor="capture-person">Who was this with?</Label>
            {people.length > 12 && (
              <Input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Type a name to narrow the list"
                aria-label="Narrow the list of people"
                className="w-full mb-1.5"
                data-testid="capture-person-filter"
              />
            )}
            {q && !matches.length && (
              <p className="mb-1.5 text-[12px] text-ink-3" role="status" data-testid="capture-person-none">
                Nobody in Orbit matches "{filter.trim()}". Try fewer letters, or add them below.
              </p>
            )}
            <Select
              id="capture-person"
              value={personId}
              onChange={(e) => {
                autoPicked.current = undefined;
                setPersonId(e.target.value);
              }}
              className="w-full"
              data-testid="capture-person"
            >
              <option value="">{existing ? 'Nobody I track' : 'Let Orbit figure it out'}</option>
              {mentioned.length > 0 && (
                <optgroup label="Mentioned in the note">
                  {mentioned.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName}
                      {p.currentOrganizationRaw ? ` · ${p.currentOrganizationRaw}` : ''}
                    </option>
                  ))}
                </optgroup>
              )}
              {rest.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName}
                  {p.currentOrganizationRaw ? ` · ${p.currentOrganizationRaw}` : ''}
                </option>
              ))}
            </Select>
            {preview && (
              <p
                className="mt-1.5 text-[12px] text-ink-2"
                data-testid="capture-match-preview"
                aria-live="polite"
              >
                {preview.kind === 'person' ? (
                  <>
                    Orbit will file this with{' '}
                    <strong className="font-medium">{preview.person.displayName}</strong>
                    {preview.why === 'calendar'
                      ? ', from your chat with them that just ended.'
                      : preview.why === 'recent'
                        ? ', who the note names and you had a chat with.'
                        : ', who the note names.'}{' '}
                    Choose someone else above to change it.
                  </>
                ) : preview.kind === 'several' ? (
                  <>
                    The note names {namedPeopleLabel(preview.people)}.{' '}
                    {preview.people.length <= 3 ? (
                      <>
                        Pick who it was with:{' '}
                        {preview.people.map((p, i) => (
                          <span key={p.id}>
                            {i > 0 && ', '}
                            <button
                              type="button"
                              className="underline underline-offset-2"
                              onClick={() => setPersonId(p.id)}
                              data-testid="capture-pick-named"
                            >
                              {preview.people.filter((x) => x.firstName === p.firstName).length > 1
                                ? `${p.displayName}${p.currentOrganizationRaw ? ` at ${p.currentOrganizationRaw}` : ''}`
                                : p.displayName}
                            </button>
                          </span>
                        ))}
                        . Or Orbit asks you after you save.
                      </>
                    ) : (
                      'Pick who it was with above, or Orbit asks you after you save.'
                    )}
                  </>
                ) : text.trim() ? (
                  'No name in the note yet. Orbit asks you who it was with after you save.'
                ) : null}
              </p>
            )}
            <button
              type="button"
              className="mt-1.5 text-[12px] text-ink-3 underline underline-offset-2 hover:text-ink"
              onClick={() => setAdding(true)}
              data-testid="capture-add-person"
            >
              Not in Orbit yet? Add them
            </button>
            {adding && <AddPersonDialog onClose={() => setAdding(false)} onAdded={(id) => setPersonId(id)} />}
          </div>
          <div>
            <Label htmlFor="capture-when">When</Label>
            <Input
              id="capture-when"
              type="datetime-local"
              value={when}
              onChange={(e) => setWhenManual(e.target.value)}
              data-testid="capture-when"
            />
            {chatEvent && !whenManual && (
              <p className="mt-1.5 text-[12px] text-ink-3" data-testid="capture-when-chat">
                The time of your chat with {nameOf(chatEvent.attendeePersonIds[0]!)}.
              </p>
            )}
            {bookedLater && (
              <p className="mt-1.5 text-[12px] text-warn" data-testid="capture-booked-later">
                Your chat with {nameOf(filedWith)} is booked for {chatTimeLabel(bookedLater.startAt)}, after
                this time. Orbit adds the note to their page and keeps the chat booked. Notes from that chat?
                Set When to after it started.
              </p>
            )}
          </div>
        </div>
        {!existing && (
          <div
            className="flex flex-wrap items-center gap-2 text-[13px]"
            role="group"
            aria-label="How you took this note"
          >
            <span className="text-ink-3">How you took it</span>
            {(
              [
                ['manual', 'Typed'],
                ['wispr_capture', 'Dictated'],
                ['granola_email', 'Notetaker app'],
              ] as const
            ).map(([k, l]) => (
              <button
                key={k}
                onClick={() => setSource(k)}
                aria-pressed={source === k}
                className={`h-8 px-3 rounded-full border text-[12px] ${source === k ? 'border-ink bg-ink text-white' : 'border-line text-ink-2'}`}
              >
                {l}
              </button>
            ))}
          </div>
        )}
        {/* one button that says who the note is saved for: the person picked, or the one person the note names. On a
            phone it is the full width, and on any screen it has room under it, so the floating morning brief never covers it */}
        <div className="flex items-center gap-3 pb-28">
          <Button
            variant={existing && !personId ? 'secondary' : 'primary'}
            className="w-full md:w-auto md:ml-auto"
            disabled={busy || (!existing && !text.trim())}
            onClick={save}
            data-testid="capture-save"
          >
            {busy
              ? 'Saving…'
              : existing
                ? personId
                  ? `Save note for ${person?.displayName ?? 'them'}`
                  : 'Save without a person'
                : filedPerson
                  ? `Save for ${filedPerson.displayName}`
                  : 'Save note'}
          </Button>
        </div>
      </div>
    </div>
  );
}
