import { readFileSync } from 'node:fs';
import path from 'node:path';
import jpeg from 'jpeg-js';
import { beforeEach, describe, expect, it } from 'vitest';
import { drawPeople, openGif, readImage, type Spot } from '../../functions/_shared/email/draw.ts';
import {
  BASE_URL,
  drawnPicture,
  forgetDrawings,
  initialsFor,
  photoAllowed,
} from '../../functions/_shared/email/pictures.ts';

/** The pictures in Orbit's emails: the shared line drawings with a student's own people put into them. */

const DIR = path.resolve(import.meta.dirname, '../../../apps/web/public/email/base');
const file = (name: string) => new Uint8Array(readFileSync(path.join(DIR, name)));
const plans = JSON.parse(readFileSync(path.join(DIR, 'pictures.json'), 'utf8')) as Record<
  string,
  { h: number; spots: Spot[] }
>;
const names = Object.keys(plans).filter((k) => k !== 'letters');
const STORE = 'https://ref.supabase.co';

/** a photo of one flat colour */
const photo = (r: number, g: number, b: number, size = 200) => {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) data.set([r, g, b, 255], i * 4);
  return new Uint8Array(jpeg.encode({ width: size, height: size, data }, 92).data);
};
const at = (gif: ReturnType<typeof openGif>, x: number, y: number) => {
  const k = gif.width / 600;
  const c = gif.first[Math.round(y * k) * gif.width + Math.round(x * k)]!;
  return [...gif.palette.subarray(c * 3, c * 3 + 3)];
};
const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 14);

describe('drawing people into a picture', () => {
  it.each(names)('%s: every place takes a photo, and the rest of the file is untouched', async (name) => {
    const base = file(`${name}.gif`);
    const before = openGif(base);
    expect(Math.abs(before.height / 1.5 - plans[name]!.h)).toBeLessThan(1);
    const colours = [
      [200, 40, 40],
      [40, 120, 200],
      [40, 160, 80],
    ];
    const fills = await Promise.all(
      plans[name]!.spots.map(async (_, i) => ({
        image: await readImage(photo(...(colours[i % 3] as [number, number, number]))),
      })),
    );
    const out = drawPeople(base, plans[name]!.spots, fills);
    const after = openGif(out);
    expect([after.width, after.height]).toEqual([before.width, before.height]);
    expect(Buffer.from(after.tail).equals(Buffer.from(before.tail))).toBe(true);
    plans[name]!.spots.forEach((s, i) => {
      const [x, y] = s.d ? [s.x, s.y] : [s.x + s.w! / 2, s.y + s.h! / 2];
      expect(near(at(after, x, y), colours[i % 3]!)).toBe(true);
    });
    // the page around the picture keeps its colour
    expect(near(at(after, 2, 2), [246, 245, 243])).toBe(true);
    expect(out.length).toBeLessThan(2_500_000);
  });

  it('a file that is not a picture is no photo', async () => {
    expect(await readImage(new Uint8Array([0xff, 0xd8, 1, 2, 3]))).toBeUndefined();
    expect(await readImage(new TextEncoder().encode('<html>'))).toBeUndefined();
  });
});

describe('the picture of one email', () => {
  beforeEach(forgetDrawings);
  const net = (o: { photo?: () => Response; store?: number } = {}) => {
    const calls: { url: string; method: string; body?: unknown }[] = [];
    const f = (async (u: string, init?: RequestInit) => {
      calls.push({ url: String(u), method: init?.method ?? 'GET', body: init?.body });
      if (String(u).startsWith(`${BASE_URL}/`))
        return new Response(file(String(u).slice(BASE_URL.length + 1)) as BodyInit);
      if (String(u).startsWith(STORE)) return new Response('{}', { status: o.store ?? 200 });
      return o.photo?.() ?? new Response(photo(200, 40, 40) as BodyInit);
    }) as unknown as typeof fetch;
    return { calls, f };
  };
  const storage = { url: STORE, serviceKey: 'service-key-placeholder' };
  const lin = (n: number) =>
    `https://media.licdn.com/dms/image/v2/${n}/profile-displayphoto-scale_200_200/0/1`;

  it('reads the photos, keeps the picture under a random name and says where it is', async () => {
    const { calls, f } = net();
    const p = await drawnPicture({ fetch: f, storage }, 'reply', {
      you: { name: 'Lena Ott', photoUrl: 'https://lh3.googleusercontent.com/a/abc=s96-c' },
      them: { name: 'Priya Nair', photoUrl: lin(1) },
    });
    expect(p.height).toBe(plans.reply!.h);
    expect(p.src).toMatch(
      /^https:\/\/ref\.supabase\.co\/storage\/v1\/object\/public\/email-pictures\/[0-9a-f-]{36}\.gif$/,
    );
    expect(p.src).not.toMatch(/lena|priya/i);
    // Google's small photo is asked for larger
    expect(calls.some((c) => c.url.endsWith('/abc=s256-c'))).toBe(true);
    const kept = openGif(calls.find((c) => c.method === 'POST')!.body as Uint8Array);
    expect(near(at(kept, 496, 170), [200, 40, 40])).toBe(true);
  });

  it('a photo that is gone becomes initials', async () => {
    const { calls, f } = net({ photo: () => new Response('', { status: 403 }) });
    await drawnPicture({ fetch: f, storage }, 'reply', { them: { name: 'Priya Nair', photoUrl: lin(1) } });
    const kept = openGif(calls.find((c) => c.method === 'POST')!.body as Uint8Array);
    // a coloured ground at the edge of the disc, not the empty place
    expect(near(at(kept, 440, 170), [47, 104, 173])).toBe(true);
  });

  it('nowhere to keep it, or the store refusing: the shared drawing', async () => {
    const plain = `${BASE_URL}/reply.gif`;
    expect((await drawnPicture({ fetch: net().f }, 'reply', {})).src).toBe(plain);
    expect((await drawnPicture({ fetch: net({ store: 500 }).f, storage }, 'reply', {})).src).toBe(plain);
  });

  it('opens photos only from LinkedIn, Google and our own store', () => {
    expect(photoAllowed(lin(1))).toBe(true);
    expect(photoAllowed('https://lh3.googleusercontent.com/a/x')).toBe(true);
    expect(photoAllowed(`${STORE}/storage/v1/object/public/people-photos/a.jpg`, STORE)).toBe(true);
    for (const bad of [
      'http://media.licdn.com/a',
      'https://licdn.com.evil.example/a',
      'https://169.254.169.254/latest',
      `${STORE}/rest/v1/users`,
      'not a url',
      null,
    ])
      expect(photoAllowed(bad, STORE)).toBe(false);
  });

  it('someone shown twice has one colour, and a tall place is filled to its foot', async () => {
    const letters = {
      sheet: (await readImage(file('letters.png')))!,
      ...(plans.letters as unknown as { size: number; glyphs: Record<string, [number, number]> }),
    };
    const cold = openGif(
      drawPeople(
        file('cold.gif'),
        plans.cold!.spots,
        plans.cold!.spots.map((s) => ({ initials: s.k === 'you' ? 'SR' : 'KM', who: s.k })),
        letters,
      ),
    );
    // just inside the left edge, clear of the letters
    const grounds = (k: string) =>
      plans.cold!.spots.filter((s) => s.k === k).map((s) => at(cold, s.x, s.y - s.d! / 2 + 5));
    for (const k of ['you', 'them']) for (const c of grounds(k)) expect(near(c, grounds(k)[0]!)).toBe(true);
    expect(near(grounds('you')[0]!, grounds('them')[0]!)).toBe(false);

    const tall = plans.quiet!.spots.find((s) => s.w && s.k === 'p')!;
    const quiet = openGif(
      drawPeople(
        file('quiet.gif'),
        [tall],
        [{ image: { width: 1, height: 1, data: new Uint8Array([10, 120, 30, 255]) } }],
      ),
    );
    expect(near(at(quiet, tall.x + tall.w! / 2, tall.y + tall.h! - 12), [10, 120, 30])).toBe(true);
  });

  it('initials: the first letter of the first and last names', () => {
    expect(initialsFor('Priya K. Nair')).toBe('PN');
    expect(initialsFor('Cher')).toBe('C');
    expect(initialsFor(null)).toBe('');
  });
});
