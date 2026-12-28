/**
 * Screenshots that go with "/fb" (appFeedback.ts). Each is drawn again in the browser before anything else: smaller,
 * and without what a photo carries about where and when it was taken. One waiting to be sent sits in a small database
 * of its own (localStorage has no room for pictures) under the note it belongs to.
 */
import { FEEDBACK_LIMITS, type FeedbackShot, type FeedbackShotType } from '@orbit/core';
import Dexie, { type EntityTable } from 'dexie';

export const MAX_SHOTS = FEEDBACK_LIMITS.shots;
export const srcOf = (s: Pick<FeedbackShot, 'type' | 'data'>) => `data:${s.type};base64,${s.data}`;
/** What a note says when only pictures were sent. */
export const onlyShots = (n: number) => (n === 1 ? 'Screenshot' : `${n} screenshots`);
export const isPicture = (f: File) =>
  f.type.startsWith('image/') || /\.(?:hei[cf]|png|jpe?g|webp)$/i.test(f.name);

// ---- making one ready -------------------------------------------------------------------------------------

/** The size to draw at: small text on a screenshot stays readable, and a very long page still fits a canvas. */
export function fitShot(w: number, h: number, side: number): { w: number; h: number } {
  const k = Math.min(
    1,
    side / Math.min(w, h),
    8000 / Math.max(w, h),
    Math.sqrt((side * side * 1.8) / (w * h)),
  );
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

const toBase64 = (b: Blob) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1] ?? '');
    r.onerror = () => rej(r.error);
    r.readAsDataURL(b);
  });
const encode = (c: HTMLCanvasElement, type: FeedbackShotType, q: number) =>
  new Promise<Blob | null>((res) => c.toBlob(res, type, q));

/** undefined when this browser cannot open it as a picture. */
export async function prepareShot(file: Blob): Promise<FeedbackShot | undefined> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!img.naturalWidth || !img.naturalHeight) return undefined;
    for (const [side, q] of [
      [1600, 0.86],
      [1300, 0.75],
      [900, 0.6],
    ] as const) {
      const { w, h } = fitShot(img.naturalWidth, img.naturalHeight, side);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      if (!g) return undefined;
      g.fillStyle = '#fff';
      g.fillRect(0, 0, w, h);
      g.drawImage(img, 0, 0, w, h);
      // Safari cannot write webp and hands back a png instead
      let b = await encode(c, 'image/webp', q);
      if (b?.type !== 'image/webp') b = await encode(c, 'image/jpeg', q);
      if (b && b.size <= FEEDBACK_LIMITS.shotBytes * 0.95)
        return { type: b.type as FeedbackShotType, data: await toBase64(b), w, h };
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---- waiting to be sent -----------------------------------------------------------------------------------

const DB = 'orbit-feedback';
class ShotDB extends Dexie {
  shots!: EntityTable<{ note: string; shots: FeedbackShot[] }, 'note'>;
  constructor() {
    super(DB);
    this.version(1).stores({ shots: 'note' });
  }
}
let opened: ShotDB | undefined;
const store = () => {
  opened ??= new ShotDB();
  return opened.shots;
};
/** also here, for a browser that will not keep them: they still go out while this page is open */
const inHand = new Map<string, FeedbackShot[]>();

export async function keepShots(note: string, shots: FeedbackShot[]): Promise<void> {
  if (!shots.length) return;
  inHand.set(note, shots);
  await store()
    .put({ note, shots })
    .catch(() => undefined);
}
export async function shotsOf(note: string): Promise<FeedbackShot[]> {
  const here = inHand.get(note);
  if (here) return here;
  const row = await store()
    .get(note)
    .catch(() => undefined);
  return row?.shots ?? [];
}
export async function dropShots(notes: string[]): Promise<void> {
  for (const n of notes) inHand.delete(n);
  await store()
    .bulkDelete(notes)
    .catch(() => undefined);
}
/** Every one of them, when all of Orbit's data in this browser is deleted. */
export async function forgetShots(): Promise<void> {
  inHand.clear();
  opened?.close();
  opened = undefined;
  await Dexie.delete(DB).catch(() => undefined);
}

// ---- from the message box to the note, and to the bubble in the thread -------------------------------------

export interface Sent {
  /** what to draw at once: one for each that was sent, also one that turns out not to open */
  urls: string[];
  shots: Promise<FeedbackShot[]>;
}
/** The one just sent from the chat's box, until the assistant has it. */
let going: { words: string; sent: Sent } | undefined;
/** By the message they are on. Only for as long as this page is open: the thread itself keeps words. */
const onTurn = new Map<string, Sent>();
function bind(turn: string, s: Sent): Sent {
  onTurn.set(turn, s);
  if (onTurn.size > 30) onTurn.delete(onTurn.keys().next().value!);
  return s;
}
export function sendWith(words: string, sent: Sent | undefined): void {
  going = sent && { words: words.trim(), sent };
}
/** What a message was sent with, asked as it is first drawn. The same words said another time are another message. */
export const sentOn = (turn: string, words: string): Sent | undefined =>
  onTurn.get(turn) ?? (going?.words === words.trim() ? bind(turn, going.sent) : undefined);
/** The assistant takes them, under the message as it is kept. */
export function handOver(turn: string, words: string): Sent | undefined {
  const sent = sentOn(turn, words);
  going = undefined;
  return sent;
}
