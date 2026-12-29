/**
 * The picture in an email, drawn for the student who gets it: reads the photos, puts them into one of the shared line
 * drawings (draw.ts) and keeps the result in the public bucket email-pictures under a name nobody can guess.
 *
 * An email never waits on a picture for long and never fails because of one: a photo that does not load becomes
 * initials, and when nothing can be drawn or kept the email shows the shared drawing itself, with quiet empty places.
 */
import { type Bitmap, drawPeople, type Fill, type Letters, readImage, type Spot } from './draw.ts';
import { SITE_URL } from './layout.ts';

export interface PictureDeps {
  fetch: typeof fetch;
  storage?: { url?: string; serviceKey?: string };
}

/** Someone or something in a picture. */
export interface Shown {
  name?: string | null;
  photoUrl?: string | null;
}

export interface Picture {
  src: string;
  height: number;
}

export const PICTURE_BUCKET = 'email-pictures';
export const BASE_URL = `${SITE_URL}/email/base`;
const PHOTO_MS = 6_000;
const PHOTO_BYTES = 700_000;
/** the time one picture may spend opening photos: past it the rest show initials (a function gets about 2 s of CPU) */
const OPEN_MS = 400;

type Plans = Record<string, { h: number; spots: Spot[] }> & {
  letters: { size: number; glyphs: Letters['glyphs'] };
};
/** the shared drawings, read once per instance */
const kept = new Map<string, Promise<Uint8Array>>();

async function read(deps: PictureDeps, url: string, max = 4_000_000): Promise<Uint8Array> {
  const r = await deps.fetch(url, { signal: AbortSignal.timeout(PHOTO_MS), redirect: 'error' });
  if (!r.ok) {
    await r.body?.cancel().catch(() => undefined);
    throw new Error(`${r.status}`);
  }
  if (Number(r.headers.get('content-length') ?? 0) > max) {
    await r.body?.cancel().catch(() => undefined);
    throw new Error('too big');
  }
  const b = new Uint8Array(await r.arrayBuffer());
  if (b.length > max) throw new Error('too big');
  return b;
}

function shared(deps: PictureDeps, file: string): Promise<Uint8Array> {
  const had = kept.get(file);
  if (had) return had;
  const got = read(deps, `${BASE_URL}/${file}`);
  kept.set(file, got);
  got.catch(() => kept.delete(file));
  return got;
}
/** for tests, whose sites differ */
export const forgetDrawings = () => kept.clear();

/** Photos come from LinkedIn, Google and our own store; nothing else is ever opened. */
export function photoAllowed(url: string | null | undefined, storeUrl?: string): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    if (u.hostname.endsWith('.licdn.com') || u.hostname.endsWith('.googleusercontent.com')) return true;
    return (
      !!storeUrl &&
      u.hostname === new URL(storeUrl).hostname &&
      u.pathname.startsWith('/storage/v1/object/public/')
    );
  } catch {
    return false;
  }
}

/** Google hands out a 96 pixel photo unless asked for more. */
const larger = (url: string) =>
  /\.googleusercontent\.com\//.test(url) ? url.replace(/=s\d+(-c)?$/, '=s256-c') : url;

export function initialsFor(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  return `${parts[0]?.[0] ?? ''}${parts.length > 1 ? parts[parts.length - 1]![0] : ''}`.toUpperCase();
}

/** What goes in each place: the photos are fetched together and opened one by one, each only once. */
async function fillsFor(deps: PictureDeps, who: (Shown | undefined)[]): Promise<(Fill | undefined)[]> {
  const urls = who.map((s) =>
    s && photoAllowed(s.photoUrl, deps.storage?.url) ? larger(s.photoUrl) : undefined,
  );
  const files = new Map<string, Uint8Array | undefined>();
  await Promise.all(
    [...new Set(urls)].map(async (u) => {
      if (u) files.set(u, await read(deps, u, PHOTO_BYTES).catch(() => undefined));
    }),
  );
  const images = new Map<string, Bitmap | undefined>();
  let spent = 0;
  for (const [u, file] of files) {
    if (!file || spent > OPEN_MS) continue;
    const began = performance.now();
    images.set(u, await readImage(file));
    spent += performance.now() - began;
  }
  return who.map((s, i) => {
    const image = urls[i] && images.get(urls[i]);
    if (image) return { image };
    const initials = initialsFor(s?.name);
    return initials ? { initials, who: s?.name ?? undefined } : undefined;
  });
}

/** The drawings and their heights at 600 wide (apps/web/public/email/base/pictures.json has the same ones). */
export const DRAWINGS = {
  'ready-16': 600,
  'ready-8': 600,
  'ready-3': 600,
  'ready-0': 600,
  reply: 340,
  invite: 340,
  claim: 505,
  thanks: 404,
  first: 270,
  'streak-0': 152,
  'streak-1': 152,
  'streak-2': 152,
  'streak-3': 152,
  'streak-4': 152,
  'streak-5': 152,
  'streak-6': 152,
  'recap-0': 450,
  'recap-1': 450,
  'recap-2': 450,
  'recap-3': 450,
  chat: 296,
  'level-1': 600,
  'level-2': 600,
  'level-3': 600,
  'level-4': 600,
  'level-5': 630,
  quiet: 470,
  'joined-1': 420,
  'joined-2': 420,
  'joined-3': 420,
  'joined-4': 420,
  help: 340,
  'waiting-2': 462,
  'waiting-3': 462,
  'follow-1': 116,
  'follow-2': 228,
  'follow-3': 340,
  'tomorrow-0': 330,
  'tomorrow-1': 330,
  'tomorrow-2': 330,
  'tomorrow-3': 330,
  'tomorrow-4': 330,
  'tomorrow-5': 330,
  'tomorrow-6': 330,
  broken: 236,
  cold: 420,
  often: 348,
} as const;
export type Drawing = keyof typeof DRAWINGS;

/** `shown` is keyed by the places' names (you, them, logo); `p` places are filled in order from a list. Never throws. */
export async function drawnPicture(
  deps: PictureDeps,
  name: Drawing,
  shown: { you?: Shown; them?: Shown; logo?: Shown; p?: Shown[] },
): Promise<Picture> {
  const plain: Picture = { src: `${BASE_URL}/${name}.gif`, height: DRAWINGS[name] };
  const { url, serviceKey } = deps.storage ?? {};
  if (!url || !serviceKey) return plain;
  try {
    const plans = JSON.parse(new TextDecoder().decode(await shared(deps, 'pictures.json'))) as Plans;
    const plan = plans[name]!;
    let n = 0;
    const who = plan.spots.map((s) => (s.k === 'p' ? shown.p?.[n++] : shown[s.k as 'you' | 'them' | 'logo']));
    const [base, sheet, fills] = await Promise.all([
      shared(deps, `${name}.gif`),
      shared(deps, 'letters.png').then(readImage),
      fillsFor(deps, who),
    ]);
    const gif = drawPeople(base, plan.spots, fills, sheet && { sheet, ...plans.letters });
    const file = `${crypto.randomUUID()}.gif`;
    const r = await deps.fetch(`${url}/storage/v1/object/${PICTURE_BUCKET}/${file}`, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'content-type': 'image/gif',
        'cache-control': 'max-age=31536000',
      },
      body: gif as BodyInit,
    });
    await r.body?.cancel().catch(() => undefined);
    return r.ok ? { ...plain, src: `${url}/storage/v1/object/public/${PICTURE_BUCKET}/${file}` } : plain;
  } catch {
    return plain;
  }
}
