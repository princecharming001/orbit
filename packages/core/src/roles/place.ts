/**
 * Places for Roles, by metro and not by spelling. A board writes "SF", "San Francisco, CA", "South San Francisco HQ"
 * or "San Jose"; a student writes "San Francisco" or "Bay Area". All of them are one metro in the place index
 * (`search/places.ts`, built from GeoNames data, CC BY 4.0), so they match each other, and the card shows one label
 * for the metro.
 *
 * The index is large and is passed in: the server builds it once, the browser loads it on demand and hands it over
 * with `setRolePlaces`. Until it is there every function here falls back to what Roles did before (the wanted words
 * found inside the place as written), so nothing breaks while it loads, and a place the index does not know still
 * matches by its words.
 */
import { foldPlace, type PlaceIndex } from '../search/places';

let shared: PlaceIndex | undefined;

/** The place index every Roles function reads from here on (undefined takes it away again, for tests). */
export function setRolePlaces(index: PlaceIndex | undefined): void {
  shared = index;
  keyCache.clear();
  wantCache.clear();
}

export function rolePlaces(): PlaceIndex | undefined {
  return shared;
}

const keyCache = new Map<string, string[]>();
const wantCache = new Map<string, string[]>();
const hold = <T>(cache: Map<string, T>, key: string, value: T): T => {
  if (cache.size > 20_000) cache.clear();
  cache.set(key, value);
  return value;
};

/** "Remote - US", "New York, NY (HQ)", "US-Remote": the place itself, the words around it taken off. */
function bare(place: string): string {
  return place
    .replace(/\((?:[^)]*)\)/g, ' ')
    .replace(/\b(?:remote|hybrid|on-?site|onsite|hq|headquarters|office)\b/gi, ' ')
    .replace(/^[\s,;:/-]+|[\s,;:/-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * What one written place is, as keys two places can be compared by: its metro (`m:sf_bay`), its region
 * (`r:california`) and its country (`c:US`). Empty when the index does not know it, or is not loaded.
 */
export function placeKeysOf(place: string, index: PlaceIndex | undefined = shared): string[] {
  if (!index || !place?.trim()) return [];
  const own = index === shared;
  const hit = own ? keyCache.get(place) : undefined;
  if (hit) return hit;
  const clean = bare(place) || place;
  const r =
    index.read(clean) ??
    // "Israel, Tel Aviv" (the country first), "United States - Seattle"
    index.read(clean.split(',').reverse().join(',')) ??
    index.read(clean.replace(/\s+-\s+/g, ', ')) ??
    index.read(
      clean
        .split(/\s+-\s+/)
        .reverse()
        .join(', '),
    );
  const out: string[] = [];
  if (r?.metro) out.push(`m:${r.metro}`);
  if (r?.region) out.push(`r:${r.region}`);
  if (r?.country) out.push(`c:${r.country}`);
  return own ? hold(keyCache, place, out) : out;
}

/** Every key of a role's places, each once. */
export function placeKeysOfAll(places: string[], index: PlaceIndex | undefined = shared): string[] {
  const out = new Set<string>();
  for (const p of places ?? []) for (const k of placeKeysOf(p, index)) out.add(k);
  return [...out];
}

/**
 * What a place the student names means, as the keys a role may have: "San Francisco", "SF", "Bay Area" and
 * "San Jose" are the metro; "California" the region; "US" the country. Empty when the index does not know the name.
 */
export function wantedPlaceKeys(wanted: string, index: PlaceIndex | undefined = shared): string[] {
  if (!index || !wanted?.trim()) return [];
  const own = index === shared;
  const hit = own ? wantCache.get(wanted) : undefined;
  if (hit) return hit;
  let out: string[] = [];
  const t = index.target(wanted) ?? index.target(bare(wanted));
  if (t?.metro) out = [`m:${t.metro}`];
  else if (t?.region) out = [`r:${t.region}`];
  else if (t?.country) out = [`c:${t.country}`];
  else if (!t) {
    // "Austin, TX", "San Jose, CA": a city written with its state reads as a place, not as a name
    const r = index.read(bare(wanted) || wanted);
    if (r?.metro) out = [`m:${r.metro}`];
    else if (r?.region) out = [`r:${r.region}`];
    else if (r?.country) out = [`c:${r.country}`];
  }
  // a metro's own label that joins two cities ("Minneapolis-St. Paul", "Raleigh-Durham"): its first city
  if (!out.length && /[-–/]/.test(wanted)) {
    const first = index.target(wanted.split(/\s*[-–/]\s*/)[0] ?? '');
    if (first?.metro) out = [`m:${first.metro}`];
  }
  return own ? hold(wantCache, wanted, out) : out;
}

const within = (place: string, wanted: string) => {
  const w = wanted.trim().toLowerCase();
  return !!w && place.toLowerCase().includes(w);
};

/** Whether one written place is the place the student names: the same metro, region or country, or its words. */
export function placeIs(place: string, wanted: string, index: PlaceIndex | undefined = shared): boolean {
  if (within(place, wanted)) return true;
  const want = wantedPlaceKeys(wanted, index);
  if (!want.length) return false;
  const have = placeKeysOf(place, index);
  return want.some((k) => have.includes(k));
}

/** Whether any of a role's places is one of the places wanted. */
export function placeIn(places: string[], wanted: string[], index: PlaceIndex | undefined = shared): boolean {
  return (places ?? []).some((p) => (wanted ?? []).some((w) => placeIs(p, w, index)));
}

/** Whether every one of a role's places is among the places named (what "not these places" rules out). */
export function placesAllIn(
  places: string[],
  named: string[],
  index: PlaceIndex | undefined = shared,
): boolean {
  return (
    (places?.length ?? 0) > 0 &&
    (named?.length ?? 0) > 0 &&
    places.every((p) => named.some((w) => placeIs(p, w, index)))
  );
}

/** How a metro is written on a card, where its full name is long. */
const METRO_SHORT: Record<string, string> = {
  sf_bay: 'SF Bay Area',
  nyc: 'New York',
  la: 'Los Angeles',
  dc: 'Washington, DC',
  dallas: 'Dallas-Fort Worth',
  miami: 'Miami',
  raleigh: 'Raleigh-Durham',
  minneapolis: 'Minneapolis-St. Paul',
  tampa: 'Tampa Bay',
  cleveland: 'Cleveland',
  salt_lake: 'Salt Lake City',
};

function shortMetro(id: string, label: string): string {
  const known = METRO_SHORT[id];
  if (known) return known;
  // "Greater Boston", "Austin, Texas Metropolitan Area", "Denver Metropolitan Area", "Greater Seattle Area"
  return label
    .replace(/^Greater /, '')
    .replace(/,.*$/, '')
    .replace(/(?: (?:Metropolitan|Metroplex|Metro|Region|Area))+$/, '')
    .trim();
}

const titleCase = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/**
 * One written place as a card shows it: one form for each metro ("SF", "San Francisco, CA" and "San Jose" are all
 * "SF Bay Area"), "Remote" for a remote place, otherwise the city without its state or country.
 */
export function placeLabel(place: string, index: PlaceIndex | undefined = shared): string {
  const raw = (place ?? '').trim();
  if (!raw) return '';
  const metro = placeKeysOf(raw, index).find((k) => k.startsWith('m:'));
  if (metro && index) {
    const id = metro.slice(2);
    const full = index.metroLabel(id) ?? id;
    // the short form only when it is still a name the index reads as this metro (a student filters by it)
    const short = shortMetro(id, full);
    return wantedPlaceKeys(short, index).includes(metro) ? short : full;
  }
  if (/^\s*remote\b/i.test(raw) || /\bremote\s*$/i.test(raw)) {
    const rest = bare(raw);
    return rest && rest.length > 2 ? `Remote, ${rest}` : 'Remote';
  }
  const city = raw
    .replace(/\((?:[^)]*)\)/g, ' ')
    .replace(/,\s*[A-Z]{2}(?:,\s*[A-Za-z .]+)?$/, '')
    .replace(/,\s*(?:United States|USA|US|United Kingdom|UK|Canada)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return city === city.toLowerCase() ? titleCase(city) : city || raw;
}

/** A role's places as the card lists them: one label a metro, in the order written. */
export function placeLabels(places: string[], index: PlaceIndex | undefined = shared): string[] {
  const out: string[] = [];
  for (const p of places ?? []) {
    const l = placeLabel(p, index);
    if (l && !out.some((o) => foldPlace(o) === foldPlace(l))) out.push(l);
  }
  return out;
}
