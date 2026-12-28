/**
 * Screenshots that go with "/fb" (appFeedback.ts) or with a message in the chat. Each is drawn again in the browser before anything else: smaller,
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

type Fit = { bytes: number; tries: readonly (readonly [side: number, quality: number])[] };
const FOR_FEEDBACK: Fit = {
  bytes: FEEDBACK_LIMITS.shotBytes * 0.95,
  tries: [
    [1600, 0.86],
    [1300, 0.75],
    [900, 0.6],
  ],
};
/** Every picture in a conversation goes to the assistant again with each message, so these are kept small. */
export const FOR_CHAT: Fit = {
  bytes: 125_000,
  tries: [
    [1000, 0.82],
    [860, 0.7],
    [720, 0.55],
    [520, 0.45],
  ],
};

/** undefined when this browser cannot open it as a picture. */
export async function prepareShot(file: Blob, fit = FOR_FEEDBACK): Promise<FeedbackShot | undefined> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!img.naturalWidth || !img.naturalHeight) return undefined;
    for (const [side, q] of fit.tries) {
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
      if (b && b.size <= fit.bytes)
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

// ---- on a message ------------------------------------------------------------------------------------------

/** Pictures on their way with a message. */
export interface Sent {
  /** what to draw at once: one for each that was sent, also one that turns out not to open */
  urls: string[];
  shots: Promise<FeedbackShot[]>;
}
/**
 * The ones on a "/fb" in the chat, by the message they are on, for as long as this page is open: feedback goes to
 * the team, and the conversation itself keeps only its words. (Those on an ordinary message are kept with it.)
 */
const onTurn = new Map<string, Sent>();
export function keepOn(turn: string, sent: Sent): void {
  onTurn.set(turn, sent);
  if (onTurn.size > 30) onTurn.delete(onTurn.keys().next().value!);
}
export const sentOn = (turn: string): Sent | undefined => onTurn.get(turn);

interface ImageBlock {
  type: 'image';
  source: { type: 'base64'; media_type: FeedbackShotType; data: string };
}
/** As the assistant takes them, and as the conversation keeps them. */
export const imageBlocks = (shots: FeedbackShot[]): ImageBlock[] =>
  shots.map((s) => ({ type: 'image', source: { type: 'base64', media_type: s.type, data: s.data } }));
/** The pictures on a stored message, to draw and to send again. */
export function sentIn(content: unknown): Sent | undefined {
  if (!Array.isArray(content)) return undefined;
  const shots = (content as ImageBlock[])
    .filter((b) => b?.type === 'image' && b.source?.type === 'base64')
    .map((b): FeedbackShot => ({ type: b.source.media_type, data: b.source.data, w: 0, h: 0 }));
  return shots.length ? { urls: shots.map(srcOf), shots: Promise.resolve(shots) } : undefined;
}
