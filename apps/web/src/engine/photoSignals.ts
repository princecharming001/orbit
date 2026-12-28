/**
 * What the screen tells the photo queue (engine/photoQueue.ts), kept apart so the Avatar imports nothing heavy:
 * which people are on screen right now (their photos are fetched first), everyone a screen showed this visit (plan 35
 * B4: only they are fetched at all; the queue keeps the list across visits), and which photo links would not load (a
 * fresh one is due). All in memory: it is about this visit.
 */

/** person id -> how many Avatars show them, and when the latest appeared (a counter: later is higher) */
const onScreen = new Map<string, { count: number; seq: number }>();
/** person id -> the photo link that failed to load */
const broken = new Map<string, string>();
/** person id -> the photo link that is too small for the large space it is shown in */
const small = new Map<string, string>();
/** photo links that failed to load twice this visit, whoever they were shown for: no screen tries one again */
const deadLinks = new Set<string>();
/** person id -> when a screen last showed them (ms), kept after they leave it */
const seenAt = new Map<string, number>();
const listeners = new Set<() => void>();
let seq = 0;

function notify(): void {
  for (const fn of listeners) fn();
}

/**
 * A screen shows this person (a row's Avatar, a dot on the Map big enough to carry a face). Cheap and silent, so the
 * Map can call it as it draws: their photo becomes one the queue may fetch.
 */
export function seenPerson(personId: string, at = Date.now()): void {
  seenAt.set(personId, at);
}

/** Everyone a screen showed this visit, with when they were last shown (ms). */
export function seenPeople(): Map<string, number> {
  return new Map(seenAt);
}

/** An Avatar for this person is on screen. Returns the call that says it left. */
export function photoWanted(personId: string): () => void {
  seenPerson(personId);
  const cur = onScreen.get(personId);
  onScreen.set(personId, { count: (cur?.count ?? 0) + 1, seq: ++seq });
  notify();
  return () => {
    const now = onScreen.get(personId);
    if (!now) return;
    if (now.count <= 1) onScreen.delete(personId);
    else onScreen.set(personId, { ...now, count: now.count - 1 });
  };
}

/** This person's photo link did not load. */
export function photoBroken(personId: string, src: string): void {
  if (broken.get(personId) === src) return;
  broken.set(personId, src);
  notify();
}

/** This person's photo is shown large and is too small for it: a larger one is worth asking for. */
export function photoSmall(personId: string, src: string): void {
  if (small.get(personId) === src) return;
  small.set(personId, src);
  notify();
}

/** The link that was too small for its space for this person, if any. */
export function smallPhoto(personId: string): string | undefined {
  return small.get(personId);
}

/** A picture link failed to load twice: the next Avatar given it shows the initials without asking for it again. */
export function photoLinkDead(src: string): void {
  deadLinks.add(src);
}

/** Whether this link already failed to load twice this visit. */
export function isPhotoLinkDead(src: string): boolean {
  return deadLinks.has(src);
}

/** The link that failed to load for this person, if any. */
export function brokenPhoto(personId: string): string | undefined {
  return broken.get(personId);
}

/** Who is on screen, by person id, with a rank: the higher, the more recently they appeared. */
export function onScreenRank(): Map<string, number> {
  return new Map([...onScreen].map(([id, v]) => [id, v.seq]));
}

/** Hear about someone appearing or a photo failing, so a fetch can happen sooner. */
export function subscribePhotoSignals(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function resetPhotoSignalsForTests(): void {
  onScreen.clear();
  broken.clear();
  small.clear();
  deadLinks.clear();
  seenAt.clear();
  listeners.clear();
  seq = 0;
}
