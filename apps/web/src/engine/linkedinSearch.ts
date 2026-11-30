/**
 * Finding new people on LinkedIn. With LinkedIn connected live in this browser (no Orbit account), the search runs
 * from the student's own LinkedIn (second- and third-degree people, so the results are people they do not know yet);
 * with an Orbit account a typed name is searched by Orbit's server, from the LinkedIn linked there (anyone on
 * LinkedIn). The ones they pick become people in Orbit with a chat at "to contact". The sample student searches a
 * mock pool.
 */
import type { CoffeeChat, Person, User } from '@orbit/core';
import {
  isLinkedInMemberId,
  linkedInProfileUrl,
  linkedInSlug,
  newId,
  normalizeLinkedInUrl,
  roleFromHeadline,
} from '@orbit/core';
import { db } from '../db/schema';
import {
  mockLinkedInFoundAt,
  mockLinkedInSearchPage,
  usesMockConnectors,
} from '../integrations/connectorsMock';
import { callApi, isServerUser } from '../integrations/orbitApi';
import {
  type LinkedInFound,
  type LinkedInSearchQuery,
  SEARCH_LIMIT_STATUS,
  searchLinkedIn,
  unipileConfigured,
} from '../integrations/unipile';
import { linkedInSourceFor } from './enrichment/sources';
import { updateEdgesFor } from './graph';
import { LIVE_SOON, liveLinkedInAccount, refreshLinkedInFromServer } from './linkedinLive';
import { addPersonByHand } from './people';
import { freshPhoto } from './photos';

/** Ids of search results start with this, so add_sourced can tell them from the server's recommendations. */
export const LINKEDIN_FOUND_PREFIX = 'li:';

/** Results of this session's searches, by id, so the student can add the ones they pick. */
const found = new Map<string, LinkedInFound>();

export interface FoundView extends LinkedInFound {
  id: string;
  /** someone Orbit already has */
  knownPersonId?: string;
}

/** A search can run from this browser's LinkedIn: live LinkedIn is connected here (or this is the sample student). */
export async function linkedInSearchReady(user: Pick<User, 'id'>): Promise<boolean> {
  if (isServerUser(user.id)) return false;
  const row = await liveLinkedInAccount(user.id);
  if (!row || row.status === 'revoked' || !row.externalAccountId) return false;
  return usesMockConnectors(user.id) || (unipileConfigured() && !!row.accessToken);
}

/**
 * A typed name can be looked up on LinkedIn (lookUpLinkedInPeople): with an Orbit account, LinkedIn is linked on
 * Orbit's server and the server searches; otherwise the LinkedIn connected in this browser does. A signed-in browser
 * that has not mirrored the server's link yet asks the server once before saying no.
 */
export async function linkedInLookupReady(user: Pick<User, 'id'>): Promise<boolean> {
  if (!isServerUser(user.id)) return linkedInSearchReady(user);
  const linked = async () => {
    const row = await liveLinkedInAccount(user.id);
    return !!row && row.status !== 'revoked' && !!row.externalAccountId;
  };
  if (await linked()) return true;
  await refreshLinkedInFromServer(user).catch(() => false);
  return linked();
}

export type LinkedInSearchOutcome =
  | { ok: true; people: FoundView[]; cursor?: string; total?: number }
  | { ok: false; message: string; limit?: boolean };

/** The filters a structured search can add to (or use instead of) keywords; LinkedIn ANDs them. */
export type LinkedInSearchFilters = Pick<LinkedInSearchQuery, 'title' | 'company' | 'school' | 'location'>;

/**
 * One page of a LinkedIn people search from the student's own account (second and third degree). Keywords alone
 * (chat, the Map) or with filters (Discover); `cursor` asks for the page after the one that returned it.
 */
export async function searchLinkedInLive(
  user: Pick<User, 'id'>,
  keywords: string | undefined,
  opts: {
    fetch?: typeof fetch;
    filters?: LinkedInSearchFilters;
    cursor?: string;
    /** which degrees: second and third unless said (a name looked up asks for all three, as LinkedIn's own box does) */
    distance?: (1 | 2 | 3)[];
  } = {},
): Promise<LinkedInSearchOutcome> {
  const row = await liveLinkedInAccount(user.id);
  if (!row?.externalAccountId) return { ok: false, message: 'Connect LinkedIn in Settings first.' };
  let people: LinkedInFound[];
  let cursor: string | undefined;
  let total: number | undefined;
  const filters = Object.fromEntries(
    Object.entries(opts.filters ?? {}).filter(([, v]) => typeof v === 'string' && v.trim()),
  ) as LinkedInSearchFilters;
  if (usesMockConnectors(user.id)) {
    const page = mockLinkedInSearchPage({ keywords, ...filters }, opts.cursor);
    people = page.people;
    cursor = page.cursor;
    total = page.total;
  } else {
    const r = await searchLinkedIn(
      row.externalAccountId,
      {
        keywords: keywords?.trim() || undefined,
        ...filters,
        distance: opts.distance ?? [2, 3],
        cursor: opts.cursor,
      },
      { token: row.accessToken, fetch: opts.fetch },
    );
    if (!r.ok)
      return {
        ok: false,
        message: r.reason === 'unconfigured' ? LIVE_SOON : r.message,
        limit: r.status === SEARCH_LIMIT_STATUS || undefined,
      };
    people = r.value.people;
    cursor = r.value.cursor;
    total = r.value.total;
  }
  const mine = await db.people.where('userId').equals(user.id).toArray();
  const known = new Map(mine.filter((p) => p.linkedinMemberId).map((p) => [p.linkedinMemberId!, p]));
  // someone Orbit already has, found again: a fresh LinkedIn photo, and the headline where Orbit had none
  for (const f of people) {
    const p = known.get(f.memberId);
    if (p && (freshPhoto(p.photoUrl, f.pictureUrl) !== p.photoUrl || (!p.headline && f.headline)))
      await db.people.update(p.id, {
        photoUrl: freshPhoto(p.photoUrl, f.pictureUrl),
        headline: p.headline ?? f.headline,
      });
  }
  return {
    ok: true,
    people: people.map((p) => {
      const id = `${LINKEDIN_FOUND_PREFIX}${p.memberId}`;
      found.set(id, p);
      return { ...p, id, knownPersonId: known.get(p.memberId)?.id };
    }),
    cursor,
    total,
  };
}

/**
 * Make a result found earlier (Discover keeps its pages in this browser) addable again in this session: the add
 * reads this session's results, and a reload starts with none.
 */
export function rememberFound(f: LinkedInFound): string {
  const id = `${LINKEDIN_FOUND_PREFIX}${f.memberId}`;
  if (!found.has(id)) found.set(id, f);
  return id;
}

export type AddFoundOutcome =
  | {
      ok: true;
      /**
       * `created`: they were not in Orbit before this add (what an Undo may take away again). `marked`: this add made
       * them one of the student's own people (`saved`), so People lists them
       */
      people: {
        id: string;
        displayName: string;
        chatId?: string;
        created: boolean;
        chatAdded: boolean;
        marked: boolean;
      }[];
    }
  | { ok: false; message: string };

/**
 * Add people a LinkedIn search found: each becomes a person, with a chat at "to contact" unless `pipeline` is false.
 * Their edges (colleagues, classmates) are worked out at once, so the Map has routes to them straight away; their
 * member id is kept, so their LinkedIn mutuals can be looked up too.
 */
export async function addLinkedInFound(
  user: Pick<User, 'id' | 'school'>,
  ids: string[],
  now = new Date(),
  opts: {
    /**
     * false: a look-up only (searching someone on the Map to see the routes to them). They are kept as a person so
     * routes can be drawn, but nothing goes on the pipeline: adding them there is the student's own, separate choice.
     */
    pipeline?: boolean;
    /**
     * The student's own save (Discover, the chat, a pick): People lists them, though no card opens. A look-up from the
     * Map is not a save, and leaves them off the list.
     */
    saved?: boolean;
  } = {},
): Promise<AddFoundOutcome> {
  const picked = ids.map((id) => found.get(id)).filter((p): p is LinkedInFound => !!p);
  if (!picked.length) return { ok: false, message: 'Search again, then pick who to add.' };
  const out: Extract<AddFoundOutcome, { ok: true }>['people'] = [];
  for (const f of picked) {
    const { title, org: company } = roleFromHeadline(f.headline);
    // saved to contact, not someone the student knows: the company and reach views say so
    const r = await addPersonByHand(
      user.id,
      { name: f.name, linkedinUrl: f.profileUrl, title, company, source: 'linkedin_search' },
      user.school,
    );
    if (!r) continue;
    const person = r.person;
    // a save is the student's own add, like one typed in by hand: People lists someone with 'manual' among their
    // sources (core's isKnownContact) even with no card on the pipeline
    const marked = !!opts.saved && !person.sources.includes('manual');
    await db.people.update(person.id, {
      linkedinMemberId: f.memberId,
      photoUrl: freshPhoto(person.photoUrl, f.pictureUrl),
      headline: person.headline ?? f.headline,
      ...(marked ? { sources: [...person.sources, 'manual' as const] } : {}),
    });
    let chat = await db.chats
      .where('personId')
      .equals(person.id)
      .filter((c) => c.stage !== 'archived')
      .first();
    let chatAdded = false;
    if (!chat && opts.pipeline !== false) {
      chatAdded = true;
      const at = now.toISOString();
      chat = {
        id: newId('c'),
        userId: user.id,
        personId: person.id,
        organizationId: person.currentOrganizationId,
        stage: 'identified',
        stageEnteredAt: at,
        source: 'manual',
        goalTags: [],
        outreachChannel: 'linkedin',
        bumpCount: 0,
        priority: 2,
        createdAt: at,
        updatedAt: at,
      } satisfies CoffeeChat;
      await db.chats.add(chat);
      await db.stageEvents.add({
        id: newId('se'),
        userId: user.id,
        chatId: chat.id,
        toStage: 'identified',
        status: 'applied',
        actor: 'user',
        reason: 'linkedin_search:added',
        createdAt: at,
        decidedAt: at,
      });
    }
    out.push({
      id: person.id,
      displayName: person.displayName,
      chatId: chat?.id,
      created: r.created,
      chatAdded,
      marked,
    });
  }
  if (!out.length) return { ok: false, message: 'None of them could be added.' };
  await updateEdgesFor(
    user.id,
    out.map((p) => p.id),
  );
  return { ok: true, people: out };
}

export type PeopleLookup =
  | { ok: true; people: FoundView[]; cursor?: string }
  | { ok: false; reason: 'not_connected' | 'limit' | 'unavailable' };

/** A name as compared for ranking: no accents, no punctuation or emoji, lower case, single spaces. */
function nameKey(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * How well a person's name matches what was typed: 3 the same name, 2 every typed word is one of their names
 * ("sanya reddy" for "Sanya K. Reddy, CPA"), 1 every typed word starts one of their names (still typing), 0 a name
 * LinkedIn only thought close ("Sasya Reddy" for "sanya reddy").
 */
export function nameMatch(q: string, name: string): number {
  const qk = nameKey(q);
  const nk = nameKey(name);
  if (!qk || !nk) return 0;
  if (qk === nk) return 3;
  const typed = qk.split(' ');
  const names = nk.split(' ');
  if (typed.every((w) => names.includes(w))) return 2;
  if (typed.every((w) => names.some((n) => n.startsWith(w)))) return 1;
  return 0;
}

/**
 * Search results with the people whose name is what was typed first, then the rest in LinkedIn's own order (its
 * spelling guesses come after the exact names, never before them).
 */
export function rankFoundByName<T extends { name: string }>(q: string, people: T[]): T[] {
  return people
    .map((p, i) => ({ p, i, s: nameMatch(q, p.name) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.p);
}

/** The next page of the same search added to what is shown: each person once, exact names still first. */
export function mergeFoundPages<T extends { name: string; memberId: string }>(
  q: string,
  shown: T[],
  next: T[],
): T[] {
  const seen = new Set(shown.map((p) => p.memberId));
  return rankFoundByName(q, [...shown, ...next.filter((p) => !seen.has(p.memberId))]);
}

/** One search's answer per query and page in this session: typing the same name again asks LinkedIn nothing. */
const lookups = new Map<string, Promise<PeopleLookup>>();

/**
 * People on LinkedIn a typed name or role finds, for Add a person and the Map: photo, name, headline and degree, any
 * degree, people with that very name first. One page (LinkedIn's ten) is one search; `cursor`, from the page before,
 * asks for the next page, which is one more. With an account the server searches from the LinkedIn connected there;
 * otherwise the LinkedIn connected in this browser does (the sample student searches its mock pool). Each result can
 * be added with addLinkedInFound.
 */
export function lookUpLinkedInPeople(
  user: Pick<User, 'id'>,
  q: string,
  opts: { cursor?: string } = {},
): Promise<PeopleLookup> {
  const key = `${user.id}|${q.trim().toLowerCase()}|${opts.cursor ?? ''}`;
  const hit = lookups.get(key);
  if (hit) return hit;
  const run = (async (): Promise<PeopleLookup> => {
    let people: LinkedInFound[];
    let cursor: string | undefined;
    if (isServerUser(user.id)) {
      const r = await callApi('/linkedin/search', {
        q: q.trim(),
        ...(opts.cursor ? { cursor: opts.cursor } : {}),
      });
      if (!r.ok) return { ok: false, reason: 'unavailable' };
      if (!r.value.ok)
        return {
          ok: false,
          reason:
            r.value.reason === 'not_connected' || r.value.reason === 'limit' ? r.value.reason : 'unavailable',
        };
      people = r.value.people;
      cursor = r.value.cursor || undefined;
    } else {
      if (!(await linkedInSearchReady(user))) return { ok: false, reason: 'not_connected' };
      // every degree, as LinkedIn's own search box: a first-degree namesake is as much who they meant
      const r = await searchLinkedInLive(user, q, { cursor: opts.cursor, distance: [1, 2, 3] });
      if (!r.ok) return { ok: false, reason: r.limit ? 'limit' : 'unavailable' };
      people = r.people;
      cursor = r.cursor;
    }
    const mine = await db.people.where('userId').equals(user.id).toArray();
    const known = new Map(mine.filter((p) => p.linkedinMemberId).map((p) => [p.linkedinMemberId!, p.id]));
    return {
      ok: true,
      people: rankFoundByName(
        q,
        people.map((p) => ({ ...p, id: rememberFound(p), knownPersonId: known.get(p.memberId) })),
      ),
      cursor,
    };
  })();
  lookups.set(key, run);
  // a failure is not kept: the next keystroke may find LinkedIn back
  void run.then((r) => {
    if (!r.ok) lookups.delete(key);
  });
  return run;
}

export type ProfileLookup =
  | { ok: true; person: Person }
  | { ok: true; found: FoundView }
  | { ok: false; reason: 'not_connected' | 'not_found' | 'limit' | 'unavailable' };

/** The person in the student's People a LinkedIn profile link is, by its public name or member id. */
export async function personAtLinkedInUrl(userId: string, url: string): Promise<Person | undefined> {
  const slug = linkedInSlug(url);
  if (!slug) return undefined;
  const mine = await db.people.where('userId').equals(userId).toArray();
  return mine.find(
    (p) =>
      p.isHuman &&
      !p.hiddenAt &&
      (p.linkedinSlug?.toLowerCase() === slug ||
        linkedInSlug(p.linkedinUrl) === slug ||
        p.linkedinMemberId?.toLowerCase() === slug),
  );
}

type ProfileRead = { ok: true; found: LinkedInFound } | Extract<ProfileLookup, { ok: false }>;

/** One LinkedIn read per profile link in this session: pasting the same link again asks LinkedIn nothing. */
const profileReads = new Map<string, Promise<ProfileRead>>();

/** Who a profile link is on LinkedIn: one light profile read (name, headline, photo, degree), kept for the session. */
function readLinkedInProfile(user: Pick<User, 'id'>, url: string): Promise<ProfileRead> {
  const key = `${user.id}|${url}`;
  const hit = profileReads.get(key);
  if (hit) return hit;
  const run = (async (): Promise<ProfileRead> => {
    // a member id keeps its case (LinkedIn knows it only so); a public name is read as it is
    const identifier = url.slice(url.lastIndexOf('/') + 1);
    if (usesMockConnectors(user.id)) {
      if (!(await linkedInSearchReady(user))) return { ok: false, reason: 'not_connected' };
      const f = mockLinkedInFoundAt(identifier);
      return f ? { ok: true, found: f } : { ok: false, reason: 'not_found' };
    }
    const source = await linkedInSourceFor(user);
    if (!source) return { ok: false, reason: 'not_connected' };
    // no sections: who they are, their headline, photo and degree are all the row needs
    const r = await source.profile(identifier, []);
    if (!r.ok)
      return {
        ok: false,
        reason:
          r.reason === 'not_found'
            ? 'not_found'
            : r.reason === 'limit' || r.reason === 'throttled'
              ? 'limit'
              : 'unavailable',
      };
    const p = r.value;
    const memberId = p.providerId ?? (isLinkedInMemberId(identifier) ? identifier : undefined);
    const name = [p.firstName, p.lastName].filter(Boolean).join(' ').trim();
    if (!memberId || !name) return { ok: false, reason: 'not_found' };
    return {
      ok: true,
      found: {
        memberId,
        name,
        headline: p.headline,
        location: p.location,
        profileUrl:
          linkedInProfileUrl(
            p.publicIdentifier ? `https://www.linkedin.com/in/${p.publicIdentifier}` : url,
            memberId,
          ) ?? url,
        pictureUrl: p.pictureUrl,
        distance: p.distance,
      },
    };
  })();
  profileReads.set(key, run);
  // a failure is not kept: LinkedIn may be connected, or answer, a moment later
  void run.then((r) => {
    if (!r.ok) profileReads.delete(key);
  });
  return run;
}

/**
 * Who a pasted LinkedIn profile link is. Someone already in People comes straight from this browser, LinkedIn or not.
 * Anyone else is read from LinkedIn and comes back as a search result, ready to be looked at like a name found by
 * search. Looking adds nobody to People or the pipeline.
 */
export async function lookUpLinkedInProfile(user: Pick<User, 'id'>, link: string): Promise<ProfileLookup> {
  const url = normalizeLinkedInUrl(link);
  if (!url) return { ok: false, reason: 'not_found' };
  // People is asked every time (it changes as the student adds people); only LinkedIn's answer is kept
  const person = await personAtLinkedInUrl(user.id, url);
  if (person) return { ok: true, person };
  const r = await readLinkedInProfile(user, url);
  if (!r.ok) return r;
  const found = r.found;
  // someone Orbit has under their member id, whose link was kept in another form
  const mine = await db.people.where('userId').equals(user.id).toArray();
  const known = mine.find((p) => p.linkedinMemberId === found.memberId && p.isHuman && !p.hiddenAt);
  if (known) return { ok: true, person: known };
  return { ok: true, found: { ...found, id: rememberFound(found) } };
}
