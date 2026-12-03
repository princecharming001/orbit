/**
 * CH-35: a file Orbit cannot use is turned away in plain words before any tool runs, and CH-22: a note the student
 * types in the "+" box goes in as text, as a typed note.
 */
import type { User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { setOrbitApiBaseForTests } from '../../integrations/orbitApi';
import { createChatEngine } from '../agent';
import { typedFile, typedSaid, unusableFile } from '../agent/attachFile';
import { ChatStore } from '../agent/store';
import { execute, registry } from '../registry';
import type { TurnEvent } from '../types';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const PDF = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n');

let user: User;
beforeEach(async () => {
  await wipeDatabase();
  setOrbitApiBaseForTests(null);
  user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex', school: 'Cornell University' });
});

async function attach(file: File, kind: 'note' | 'resume' | 'linkedin' | 'email') {
  const store = new ChatStore();
  const engine = createChatEngine({
    registry,
    execute,
    user,
    store,
    now: () => new Date('2026-10-06T14:00:00'),
  });
  const c = await engine.startConversation({ temporary: false });
  const events: TurnEvent[] = [];
  await engine.attach(c.id, file, kind, (e) => events.push(e));
  const said = events
    .filter((e): e is Extract<TurnEvent, { type: 'text' }> => e.type === 'text')
    .map((e) => e.delta)
    .join('');
  return { events, said, rows: await store.messages(c.id) };
}

describe('unusableFile', () => {
  it('an empty file is empty, whatever it is called', async () => {
    expect(await unusableFile(new File([], 'notes.txt', { type: 'text/plain' }), 'note')).toMatch(
      /^That file is empty, so there is nothing to add\./,
    );
    expect(await unusableFile(new File([], 'resume.pdf'), 'resume')).toMatch(/^That file is empty/);
  });

  it('a picture is not a note, even renamed .txt', async () => {
    const asNote = await unusableFile(new File([PNG], 'notes.txt', { type: 'text/plain' }), 'note');
    expect(asNote).toMatch(/^That is a picture, not text/);
    expect(asNote).toMatch(/Use a \.txt or \.md file, or type it here\./);
    expect(await unusableFile(new File([PNG], 'photo.png', { type: 'image/png' }), 'email')).toMatch(
      /^That is a picture, not text, so Orbit cannot read an email from it/,
    );
    expect(await unusableFile(new File([PNG], 'cv.pdf'), 'resume')).toMatch(
      /^That is a picture, not a resume/,
    );
  });

  it('a PDF is not plain text for a note, but is a resume', async () => {
    expect(await unusableFile(new File([PDF], 'x.txt'), 'note')).toMatch(/^That file is not plain text/);
    expect(
      await unusableFile(new File([PDF], 'Resume.pdf', { type: 'application/pdf' }), 'resume'),
    ).toBeUndefined();
  });

  it('plain text, a zip for LinkedIn and a Word resume go on', async () => {
    expect(await unusableFile(new File(['Priya said ship in week one.'], 'n.txt'), 'note')).toBeUndefined();
    expect(await unusableFile(new File(['From: a@b.co\n\nhi'], 'm.eml'), 'email')).toBeUndefined();
    expect(
      await unusableFile(new File([new Uint8Array([0x50, 0x4b, 3, 4, 0])], 'Connections.zip'), 'linkedin'),
    ).toBeUndefined();
    expect(
      await unusableFile(new File([new Uint8Array([0x50, 0x4b, 3, 4, 0])], 'Resume.docx'), 'resume'),
    ).toBeUndefined();
  });

  it('every sentence is plain: no dash, no exclamation, no tool name', async () => {
    const all = [
      await unusableFile(new File([], 'a.txt'), 'note'),
      await unusableFile(new File([PNG], 'a.txt'), 'note'),
      await unusableFile(new File([PDF], 'a.txt'), 'email'),
      await unusableFile(new File([PNG], 'a.pdf'), 'resume'),
      await unusableFile(new File([PDF], 'a.pdf'), 'linkedin'),
    ];
    for (const s of all) {
      expect(s).toBeTruthy();
      expect(s).not.toMatch(/[—–!]|tool|Something went wrong/);
    }
  });
});

describe('the "+" menu in the chat engine', () => {
  it('an empty note file says so in a sentence, saves nothing and shows no error card', async () => {
    const r = await attach(new File([], 'chat-notes.txt', { type: 'text/plain' }), 'note');
    expect(r.said).toMatch(/^That file is empty/);
    expect(r.events.some((e) => e.type === 'error')).toBe(false);
    expect(r.events.some((e) => e.type === 'tool_start')).toBe(false);
    expect(r.events.at(-1)?.type).toBe('done');
    expect(await db.notes.count()).toBe(0);
  });

  it('a PNG renamed as a note is not saved as a note', async () => {
    const r = await attach(new File([PNG], 'meeting.txt', { type: 'text/plain' }), 'note');
    expect(r.said).toMatch(/^That is a picture, not text/);
    expect(await db.notes.count()).toBe(0);
  });

  it('a real text file still becomes a note, titled by its file name', async () => {
    const r = await attach(
      new File(['Priya said to ship in week one.'], 'chat-notes.txt', { type: 'text/plain' }),
      'note',
    );
    expect(r.events.some((e) => e.type === 'tool_result')).toBe(true);
    expect(await db.notes.count()).toBe(1);
  });

  it('text typed in the box is saved as a typed note, and the thread shows what was typed', async () => {
    const text = 'Talked with Priya about the platform team. She offered to refer me.';
    const r = await attach(typedFile(text, 'note'), 'note');
    expect(r.events.some((e) => e.type === 'tool_result')).toBe(true);
    const notes = await db.notes.toArray();
    expect(notes).toHaveLength(1);
    expect(notes[0]!.rawText).toContain('She offered to refer me.');
    expect(notes[0]!.source).toBe('manual');
    const first = r.rows.find((m) => m.role === 'user');
    expect(JSON.stringify(first?.content)).toContain(typedSaid('note', text));
    expect(JSON.stringify(first?.content)).not.toContain('Attached');
  });
});

describe('typedSaid', () => {
  it('reads as the note or the email, and keeps a long one short', () => {
    expect(typedSaid('note', '  likes\n jazz ')).toBe('Note: likes jazz');
    expect(typedSaid('email', 'Hi Alex')).toBe('Email: Hi Alex');
    const long = typedSaid('note', 'word '.repeat(200));
    expect(long.length).toBeLessThan(300);
    expect(long.endsWith('…')).toBe(true);
  });
});
