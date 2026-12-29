/**
 * Puts a student's own people into one of the animated line drawings (apps/web/public/email/base, made once and shared).
 *
 * The first frame of a GIF is the finished picture, and every later frame only repaints lines. So only the first frame
 * is opened: the photos are drawn into the places kept for them, that one frame is written again with its own colours,
 * and the rest of the file is passed on byte for byte. An animated picture of someone's own network this way costs a
 * few hundred milliseconds and no canvas.
 *
 * Nothing here touches the network: pictures.ts reads the photos and keeps the result.
 */
import jpeg from 'jpeg-js';

export interface Bitmap {
  width: number;
  height: number;
  /** RGBA */
  data: Uint8Array;
}

/** A place in a drawing, in email pixels (600 wide): a disc (d), or a rounded square (w, h, r). */
export interface Spot {
  /** you, them, p (one of many people), logo */
  k: string;
  x: number;
  y: number;
  d?: number;
  w?: number;
  h?: number;
  r?: number;
  /** the band of page colour kept around it */
  b: number;
}

/** What goes in a place: a photo, or initials when there is none. */
export interface Fill {
  image?: Bitmap;
  initials?: string;
  /** whose it is: someone shown twice keeps one ground behind their initials */
  who?: string;
}

/** The letters initials are drawn with: one row of white glyphs, and where each starts and how wide it is. */
export interface Letters {
  sheet: Bitmap;
  size: number;
  glyphs: Record<string, [x: number, width: number]>;
}

const u16 = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8);

interface OpenedGif {
  width: number;
  height: number;
  palette: Uint8Array;
  /** the colour number of every pixel in the first frame */
  first: Uint8Array;
  /** everything before the first frame, and everything after it */
  head: Uint8Array;
  tail: Uint8Array;
}

/** Opens the first frame of a GIF whose first frame covers the whole picture. */
export function openGif(b: Uint8Array): OpenedGif {
  if (String.fromCharCode(...b.subarray(0, 3)) !== 'GIF') throw new Error('not a gif');
  const width = u16(b, 6);
  const height = u16(b, 8);
  const table = b[10]! & 0x80 ? 3 * 2 ** ((b[10]! & 7) + 1) : 0;
  let palette = b.subarray(13, 13 + table);
  let i = 13 + table;
  const skipBlocks = () => {
    while (b[i]) i += b[i]! + 1;
    i++;
  };
  while (b[i] === 0x21) {
    i += 2;
    skipBlocks();
  }
  if (b[i] !== 0x2c) throw new Error('gif has no picture');
  const at = i;
  if (
    u16(b, i + 1) ||
    u16(b, i + 3) ||
    u16(b, i + 5) !== width ||
    u16(b, i + 7) !== height ||
    b[i + 9]! & 0x40
  )
    throw new Error('the first frame is not the whole picture');
  const own = b[i + 9]! & 0x80 ? 3 * 2 ** ((b[i + 9]! & 7) + 1) : 0;
  if (own) palette = b.subarray(i + 10, i + 10 + own);
  i += 10 + own;
  const min = b[i++]!;
  const from = i;
  skipBlocks();
  const first = unpack(b, from, min, width * height);
  return { width, height, palette, first, head: b.subarray(0, at), tail: b.subarray(i) };
}

/** GIF's own compression, undone. */
function unpack(b: Uint8Array, from: number, min: number, size: number): Uint8Array {
  const out = new Uint8Array(size);
  const prefix = new Int16Array(4096);
  const suffix = new Uint8Array(4096);
  const length = new Uint16Array(4096);
  const clear = 1 << min;
  for (let c = 0; c < clear; c++) {
    suffix[c] = c;
    length[c] = 1;
    prefix[c] = -1;
  }
  let next = clear + 2;
  let bits = min + 1;
  let prev = -1;
  let hold = 0;
  let held = 0;
  let o = 0;
  let i = from;
  let left = b[i++]!;
  while (o < size) {
    while (held < bits) {
      if (!left) {
        left = b[i++] ?? 0;
        if (!left) return out;
      }
      hold |= b[i++]! << held;
      held += 8;
      left--;
    }
    const code = hold & ((1 << bits) - 1);
    hold >>>= bits;
    held -= bits;
    if (code === clear) {
      next = clear + 2;
      bits = min + 1;
      prev = -1;
      continue;
    }
    if (code === clear + 1) break;
    const known = code < next;
    let c = known ? code : prev;
    if (c < 0) throw new Error('bad gif');
    const n = length[c]! + (known ? 0 : 1);
    let p = o + n - 1;
    if (!known) p--;
    for (; c >= 0; c = prefix[c]!) out[p--] = suffix[c]!;
    if (!known) out[o + n - 1] = out[o]!;
    if (prev >= 0 && next < 4096) {
      prefix[next] = prev;
      suffix[next] = out[o]!;
      length[next] = length[prev]! + 1;
      next++;
      if (next === 1 << bits && bits < 12) bits++;
    }
    prev = code;
    o += n;
  }
  return out;
}

/** GIF's own compression, for 256 colours, cut into its 255 byte blocks. */
function pack(pixels: Uint8Array): Uint8Array {
  const out = new Uint8Array(pixels.length + (pixels.length >> 2) + 1024);
  let o = 0;
  let blockAt = 0;
  out[o++] = 8;
  blockAt = o++;
  let hold = 0;
  let held = 0;
  const byte = (v: number) => {
    out[o++] = v;
    if (o - blockAt === 256) {
      out[blockAt] = 255;
      blockAt = o++;
    }
  };
  let bits = 9;
  const put = (code: number) => {
    hold |= code << held;
    held += bits;
    while (held >= 8) {
      byte(hold & 255);
      hold >>>= 8;
      held -= 8;
    }
  };
  const SLOTS = 1 << 14;
  const keys = new Int32Array(SLOTS).fill(-1);
  const codes = new Uint16Array(SLOTS);
  let next = 258;
  put(256);
  let cur = pixels[0]!;
  for (let i = 1; i < pixels.length; i++) {
    const p = pixels[i]!;
    const key = (cur << 8) | p;
    let s = (key * 2654435) & (SLOTS - 1);
    while (keys[s] !== -1 && keys[s] !== key) s = (s + 1) & (SLOTS - 1);
    if (keys[s] === key) {
      cur = codes[s]!;
      continue;
    }
    put(cur);
    cur = p;
    if (next === 4096) {
      put(256);
      keys.fill(-1);
      next = 258;
      bits = 9;
    } else {
      if (next === 1 << bits) bits++;
      keys[s] = key;
      codes[s] = next++;
    }
  }
  put(cur);
  if (next === 1 << bits && bits < 12) bits++;
  put(257);
  if (held) byte(hold & 255);
  out[blockAt] = o - blockAt - 1;
  if (o - blockAt > 1) out[o++] = 0;
  return out.slice(0, o);
}

/** A photo as pixels. Only JPEG and PNG, which is what LinkedIn, Google and the logo store hand out. */
export async function readImage(bytes: Uint8Array): Promise<Bitmap | undefined> {
  try {
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      const j = jpeg.decode(bytes, { useTArray: true, maxResolutionInMP: 3, maxMemoryUsageInMB: 64 });
      return { width: j.width, height: j.height, data: j.data };
    }
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return await readPng(bytes);
  } catch {
    // a photo that will not open is a photo we do not have
  }
  return undefined;
}

/** PNG at 8 bits a channel, not interlaced: every logo and our own letter sheet. */
async function readPng(b: Uint8Array): Promise<Bitmap | undefined> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const width = v.getUint32(16);
  const height = v.getUint32(20);
  const kind = b[25]!;
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[kind];
  if (b[24] !== 8 || b[28] || !channels || width * height > 3_000_000) return undefined;
  const parts: Uint8Array[] = [];
  let colours: Uint8Array | undefined;
  let clear: Uint8Array | undefined;
  for (let i = 8; i < b.length; ) {
    const n = v.getUint32(i);
    const type = String.fromCharCode(...b.subarray(i + 4, i + 8));
    const body = b.subarray(i + 8, i + 8 + n);
    if (type === 'IDAT') parts.push(body);
    if (type === 'PLTE') colours = body;
    if (type === 'tRNS') clear = body;
    if (type === 'IEND') break;
    i += n + 12;
  }
  const stream = new Blob(parts as BlobPart[]).stream().pipeThrough(new DecompressionStream('deflate'));
  const raw = new Uint8Array(await new Response(stream).arrayBuffer());
  const row = width * channels;
  const flat = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (row + 1)]!;
    for (let x = 0; x < row; x++) {
      const at = y * row + x;
      const l = x >= channels ? flat[at - channels]! : 0;
      const u = y ? flat[at - row]! : 0;
      const c = x >= channels && y ? flat[at - row - channels]! : 0;
      let add = 0;
      if (f === 1) add = l;
      else if (f === 2) add = u;
      else if (f === 3) add = (l + u) >> 1;
      else if (f === 4) {
        const p = l + u - c;
        const [pl, pu, pc] = [Math.abs(p - l), Math.abs(p - u), Math.abs(p - c)];
        add = pl <= pu && pl <= pc ? l : pu <= pc ? u : c;
      }
      flat[at] = raw[y * (row + 1) + 1 + x]! + add;
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * channels;
    const d = i * 4;
    if (kind === 3) {
      const c = flat[s]!;
      data.set([colours![c * 3]!, colours![c * 3 + 1]!, colours![c * 3 + 2]!, clear?.[c] ?? 255], d);
    } else if (channels < 3) data.set([flat[s]!, flat[s]!, flat[s]!, channels === 2 ? flat[s + 1]! : 255], d);
    else data.set([flat[s]!, flat[s + 1]!, flat[s + 2]!, channels === 4 ? flat[s + 3]! : 255], d);
  }
  return { width, height, data };
}

/** The middle square of a photo at the size asked for: averaged when shrinking, blended when growing. */
export function squareOf(m: Bitmap, size: number): Float32Array {
  const side = Math.min(m.width, m.height);
  const [x0, y0] = [(m.width - side) / 2, (m.height - side) / 2];
  const step = side / size;
  const out = new Float32Array(size * size * 4);
  const reach = Math.max(1, step);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const cx = x0 + (x + 0.5) * step - 0.5;
      const cy = y0 + (y + 0.5) * step - 0.5;
      let [r, g, b, a, w] = [0, 0, 0, 0, 0];
      for (let sy = Math.ceil(cy - reach); sy <= cy + reach; sy++)
        for (let sx = Math.ceil(cx - reach); sx <= cx + reach; sx++) {
          const k = (1 - Math.abs(sx - cx) / reach) * (1 - Math.abs(sy - cy) / reach);
          if (k <= 0) continue;
          const at =
            (Math.min(m.height - 1, Math.max(0, sy)) * m.width + Math.min(m.width - 1, Math.max(0, sx))) * 4;
          const alpha = (m.data[at + 3]! / 255) * k;
          r += m.data[at]! * alpha;
          g += m.data[at + 1]! * alpha;
          b += m.data[at + 2]! * alpha;
          a += alpha;
          w += k;
        }
      // see-through logos sit on white
      out.set(
        [r + 255 * (w - a), g + 255 * (w - a), b + 255 * (w - a), w].map((n) => n / w),
        (y * size + x) * 4,
      );
    }
  return out;
}

/** quiet grounds for initials, all dark enough for white letters */
const GROUNDS = [
  [47, 104, 173],
  [122, 47, 158],
  [38, 126, 55],
  [178, 44, 103],
  [150, 105, 20],
] as const;

/**
 * Draws the fills into a picture's places and returns the new GIF. A place with nothing to put in it keeps its quiet
 * disc.
 */
export function drawPeople(
  base: Uint8Array,
  spots: readonly Spot[],
  fills: readonly (Fill | undefined)[],
  letters?: Letters,
): Uint8Array {
  const gif = openGif(base);
  const scale = gif.width / 600;
  const { width, height, palette, first } = gif;
  // the photos over the drawing: a colour per touched pixel, and which were touched
  const over = new Uint8Array(width * height * 3);
  const touched = new Uint8Array(width * height);
  const grounds = new Map<string, number>();
  spots.forEach((s, n) => {
    const f = fills[n];
    if (!f?.image && !(f?.initials && letters)) return;
    const wide = (s.d ?? s.w!) * scale;
    const tall = (s.d ?? s.h ?? s.w!) * scale;
    const left = (s.d ? s.x - s.d / 2 : s.x) * scale;
    const top = (s.d ? s.y - s.d / 2 : s.y) * scale;
    // the picture covers the whole place: its middle shows when the place is not square
    const px = Math.max(1, Math.round(Math.max(wide, tall)));
    const [inX, inY] = [(px - wide) / 2, (px - tall) / 2];
    const whose = f.who ?? f.initials ?? String(n);
    if (f.initials && !grounds.has(whose)) grounds.set(whose, grounds.size);
    const photo = f.image
      ? squareOf(f.image, px)
      : drawInitials(f.initials!, px, letters!, grounds.get(whose)!);
    const radius = s.d ? wide / 2 : s.r! * scale;
    for (let y = Math.max(0, Math.floor(top)); y < Math.min(height, top + tall); y++)
      for (let x = Math.max(0, Math.floor(left)); x < Math.min(width, left + wide); x++) {
        // how much of this pixel is inside the rounded shape
        const dx = Math.max(left + radius - (x + 0.5), x + 0.5 - (left + wide - radius), 0);
        const dy = Math.max(top + radius - (y + 0.5), y + 0.5 - (top + tall - radius), 0);
        const cover = Math.min(1, Math.max(0, radius - Math.hypot(dx, dy) + 0.5));
        if (!cover) continue;
        const at = y * width + x;
        const from =
          (Math.min(px - 1, Math.max(0, Math.round(y - top + inY))) * px +
            Math.min(px - 1, Math.max(0, Math.round(x - left + inX)))) *
          4;
        // the edge melts into the page, not into the disc it replaces
        const under = touched[at] ? over.subarray(at * 3, at * 3 + 3) : PAGE;
        for (let c = 0; c < 3; c++)
          over[at * 3 + c] = Math.round(photo[from + c]! * cover + under[c]! * (1 - cover));
        touched[at] = 1;
      }
  });
  const { colours, pixels } = recolour(first, palette, over, touched, width, height);
  const packed = pack(pixels);
  const out = new Uint8Array(gif.head.length + 10 + 768 + packed.length + gif.tail.length);
  out.set(gif.head, 0);
  let o = gif.head.length;
  out.set([0x2c, 0, 0, 0, 0, width & 255, width >> 8, height & 255, height >> 8, 0x87], o);
  o += 10;
  out.set(colours, o);
  o += 768;
  out.set(packed, o);
  out.set(gif.tail, o + packed.length);
  // the first frame has its own colours now, none of them see-through
  const control = gif.head.length - 8;
  if (out[control] === 0x21 && out[control + 1] === 0xf9) out[control + 3]! &= 0xfe;
  return out;
}

const PAGE = [246, 245, 243];

function drawInitials(text: string, size: number, l: Letters, n: number): Float32Array {
  const [r, g, b] = GROUNDS[n % GROUNDS.length]!;
  const out = new Float32Array(size * size * 4);
  for (let i = 0; i < size * size; i++) out.set([r, g, b, 1], i * 4);
  const chars = [
    ...text
      .normalize('NFD')
      .replace(/[^A-Za-z]/g, '')
      .toUpperCase(),
  ].slice(0, 2);
  const k = (size * 0.4) / l.size;
  const wide = chars.reduce((a, c) => a + (l.glyphs[c]?.[1] ?? 0), 0) * k;
  let x0 = (size - wide) / 2;
  const h = l.sheet.height * k;
  const y0 = (size - h) / 2;
  const reach = Math.max(1, 1 / k);
  for (const c of chars) {
    const g0 = l.glyphs[c];
    if (!g0) continue;
    const w = g0[1] * k;
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(size, y0 + h); y++)
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(size, x0 + w); x++) {
        const sx = g0[0] + (x + 0.5 - x0) / k - 0.5;
        const sy = (y + 0.5 - y0) / k - 0.5;
        let [a, t] = [0, 0];
        for (let v = Math.ceil(sy - reach); v <= sy + reach; v++)
          for (let u = Math.ceil(sx - reach); u <= sx + reach; u++) {
            const q = (1 - Math.abs(u - sx) / reach) * (1 - Math.abs(v - sy) / reach);
            if (q <= 0) continue;
            t += q;
            if (u >= g0[0] && u < g0[0] + g0[1] && v >= 0 && v < l.sheet.height)
              a += q * l.sheet.data[(v * l.sheet.width + u) * 4 + 3]!;
          }
        const on = t ? a / t / 255 : 0;
        const at = (y * size + x) * 4;
        for (let i = 0; i < 3; i++) out[at + i] = out[at + i]! + (255 - out[at + i]!) * on;
      }
    x0 += w;
  }
  return out;
}

/** 256 colours for the whole first frame: the lines keep theirs, the photos share what is left. */
function recolour(
  first: Uint8Array,
  palette: Uint8Array,
  over: Uint8Array,
  touched: Uint8Array,
  width: number,
  height: number,
): { colours: Uint8Array; pixels: Uint8Array } {
  const colours = new Uint8Array(768);
  const moved = new Int16Array(256).fill(-1);
  const pixels = new Uint8Array(first.length);
  let n = 0;
  for (let i = 0; i < first.length; i++) {
    if (touched[i]) continue;
    const c = first[i]!;
    if (moved[c]! < 0) {
      colours.set(palette.subarray(c * 3, c * 3 + 3), n * 3);
      moved[c] = n++;
    }
    pixels[i] = moved[c]!;
  }
  // the photos' colours, counted in 15-bit steps, then split where they differ most
  const count = new Uint32Array(32768);
  for (let i = 0; i < touched.length; i++)
    if (touched[i])
      count[((over[i * 3]! >> 3) << 10) | ((over[i * 3 + 1]! >> 3) << 5) | (over[i * 3 + 2]! >> 3)]!++;
  const seen: number[] = [];
  for (let k = 0; k < 32768; k++) if (count[k]) seen.push(k);
  if (!seen.length) return { colours, pixels };
  const part = (k: number, c: number) => (k >> (10 - c * 5)) & 31;
  type Box = { keys: number[]; score: number; axis: number };
  const boxOf = (keys: number[]): Box => {
    let [score, axis] = [-1, 0];
    let total = 0;
    for (const k of keys) total += count[k]!;
    for (let c = 0; c < 3; c++) {
      let [sum, sq] = [0, 0];
      for (const k of keys) {
        const v = part(k, c);
        sum += v * count[k]!;
        sq += v * v * count[k]!;
      }
      const spread = (sq - (sum * sum) / total) * [0.9, 1.2, 0.7][c]!;
      if (spread > score) [score, axis] = [spread, c];
    }
    return { keys, score: keys.length > 1 ? score : -1, axis };
  };
  const boxes = [boxOf(seen)];
  while (boxes.length < 256 - n) {
    let best = 0;
    boxes.forEach((b, i) => {
      if (b.score > boxes[best]!.score) best = i;
    });
    const b = boxes[best]!;
    if (b.score <= 0) break;
    b.keys.sort((p, q) => part(p, b.axis) - part(q, b.axis));
    let [sum, total] = [0, 0];
    for (const k of b.keys) {
      sum += part(k, b.axis) * count[k]!;
      total += count[k]!;
    }
    const mean = sum / total;
    const cut = Math.min(
      b.keys.length - 1,
      Math.max(
        1,
        b.keys.findIndex((k) => part(k, b.axis) > mean),
      ),
    );
    boxes[best] = boxOf(b.keys.slice(0, cut));
    boxes.push(boxOf(b.keys.slice(cut)));
  }
  const start = n;
  for (const b of boxes) {
    let [r, g, bl, t] = [0, 0, 0, 0];
    for (const k of b.keys) {
      r += part(k, 0) * count[k]!;
      g += part(k, 1) * count[k]!;
      bl += part(k, 2) * count[k]!;
      t += count[k]!;
    }
    colours.set(
      [r, g, bl].map((v) => Math.min(255, Math.round((v / t) * 8 + 4))),
      n++ * 3,
    );
  }
  const near = new Int16Array(32768).fill(-1);
  const nearest = (r: number, g: number, b: number) => {
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    if (near[k]! >= 0) return near[k]!;
    let [best, at] = [1e9, start];
    for (let i = 0; i < n; i++) {
      const [dr, dg, db] = [colours[i * 3]! - r, colours[i * 3 + 1]! - g, colours[i * 3 + 2]! - b];
      const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
      if (d < best) [best, at] = [d, i];
    }
    near[k] = at;
    return at;
  };
  // what each pixel's nearest colour missed goes to its neighbours, so skin stays smooth
  let now = new Float32Array((width + 2) * 3);
  let after = new Float32Array((width + 2) * 3);
  const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);
  for (let y = 0; y < height; y++) {
    after.fill(0);
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      if (!touched[at]) continue;
      const e = (x + 1) * 3;
      const want = [0, 1, 2].map((c) => clamp(over[at * 3 + c]! + now[e + c]! * 0.8));
      const i = nearest(want[0]!, want[1]!, want[2]!);
      pixels[at] = i;
      for (let c = 0; c < 3; c++) {
        const off = want[c]! - colours[i * 3 + c]!;
        now[e + 3 + c]! += (off * 7) / 16;
        after[e - 3 + c]! += (off * 3) / 16;
        after[e + c]! += (off * 5) / 16;
        after[e + 3 + c]! += off / 16;
      }
    }
    [now, after] = [after, now];
  }
  return { colours, pixels };
}
