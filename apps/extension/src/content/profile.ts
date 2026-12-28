/**
 * What the page says about the person on it: only the fields of ExtensionProfile, only from what LinkedIn has drawn
 * on the card at the top, and each of them may be missing. Reading makes no request and sends nothing: the answer
 * stays in this tab until the student opens Orbit's sidebar and the background asks for it.
 */
import type { ExtensionProfile } from '@orbit/core/extension';
import { isMemberId } from '../shared/ids';
import { cardActions, clean, nameHeading, titleName, topCard, visible, words } from './page';

const DEGREE = /^[·•\s]*([123])(?:st|nd|rd)\+?(?:\s+degree(?:\s+connection)?)?$/i;
const PRONOUNS = /^\(?(?:he|she|they|ze|xe)\s*\/\s*\w+(?:\s*\/\s*\w+)?\)?$/i;
/** Letters after a name that LinkedIn's sentence sets off with a comma, as it does the names themselves. */
const LETTERS =
  /^(?:ph\.?\s?d\.?|m\.?d\.?|mba|m\.?s\.?c?\.?|m\.?a\.?|b\.?s\.?c?\.?|j\.?d\.?|esq\.?|cpa|cfa|pmp|p\.?e\.?|r\.?n\.?|jr\.?|sr\.?|i{2,3}|iv|shrm-?s?cp|cissp|csm|ed\.?d\.?|dds|mph|mpa|msw|lcsw)$/i;

const COMMA = /,\s*|\s+and\s+/;

/**
 * The people named in LinkedIn's line about shared connections: "Harris Rao, Ana Li and 12 other mutual
 * connections", "Harris Rao and Ana Li are mutual connections", "Harris Rao is a mutual connection".
 */
export function mutualNames(line: string): string[] {
  const s = clean(line);
  if (s.length > 400 || !/\bmutual connections?\b/i.test(s)) return [];
  const said = s
    .replace(/\s+(?:is|are)\s+(?:an?\s+)?mutual connections?\b.*$/i, '')
    .replace(/,?\s*(?:\band\s+)?[\d,.]+\+?\s+(?:other\s+)?mutual connections?\b.*$/i, '')
    .replace(/,?\s*\band\s+(?:an?other|others?)\s+mutual connections?\b.*$/i, '');
  if (/\bmutual connections?\b/i.test(said)) return [];
  const names: string[] = [];
  for (const part of said.split(COMMA)) {
    const name = clean(part);
    if (!name || LETTERS.test(name) || /^\d/.test(name) || name.length > 80) continue;
    if (!names.includes(name)) names.push(name);
  }
  return names.slice(0, 3);
}

/** The lines of text on the card after the name, in page order, each once, without buttons. */
function lines(card: Element, heading: Element): { el: Element; text: string }[] {
  const out: { el: Element; text: string }[] = [];
  for (const el of card.querySelectorAll('*')) {
    if (heading === el || heading.contains(el) || el.contains(heading)) continue;
    if (!(heading.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    if (el.closest('button, [role="button"], svg, script, style, [data-orbit-button]')) continue;
    // an element that holds words itself, not only through its children
    const own = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && clean(n.textContent));
    if (!own || out.some((l) => l.el.contains(el)) || !visible(el)) continue;
    const text = clean(el.textContent);
    if (text) out.push({ el, text });
  }
  return out;
}

function degreeOf(all: { text: string }[]): 1 | 2 | 3 | undefined {
  for (const { text } of all) {
    const m = text.match(DEGREE);
    if (m) return Number(m[1]) as 1 | 2 | 3;
  }
  return undefined;
}

function headlineOf(all: { el: Element; text: string }[], name: string): string | undefined {
  for (const { el, text } of all) {
    if (text.length < 2 || text === name || DEGREE.test(text) || PRONOUNS.test(text)) continue;
    if (/^[·•|\s]+$/.test(text)) continue;
    // the first line that is a link (a company, a school, Contact info) is past where a headline would be
    if (el.closest('a[href]')) {
      if (el.closest('a[href]')?.contains(el) && /\/(?:verify|premium|in)\//.test(el.closest('a')!.href))
        continue;
      return undefined;
    }
    // the place stands beside "Contact info": this profile has no headline
    const beside = clean(el.parentElement?.textContent);
    if (beside.length < text.length + 40 && /contact info/i.test(beside)) return undefined;
    return text.slice(0, 400);
  }
  return undefined;
}

function companyOf(card: Element): string | undefined {
  for (const el of card.querySelectorAll('[aria-label]')) {
    const m = clean(el.getAttribute('aria-label')).match(/^current company:\s*(.+?)(?:\.\s*click\b.*)?$/i);
    if (m) return m[1]!.slice(0, 200);
  }
  for (const a of card.querySelectorAll<HTMLAnchorElement>('a[href*="/company/"]')) {
    const t = words(a);
    if (t && visible(a)) return t.slice(0, 200);
  }
  return undefined;
}

function photoOf(card: Element, name: string): string | undefined {
  const imgs = [...card.querySelectorAll('img')].filter((i) => /^https:\/\//.test(i.src));
  const face =
    imgs.find((i) => /profile-displayphoto/.test(i.src)) ??
    imgs.find((i) => clean(i.alt).startsWith(name) && !/background/.test(i.src));
  return face?.src;
}

function mutualsOf(card: Element): { name: string; slug?: string }[] | undefined {
  for (const a of card.querySelectorAll('a[href], span, p')) {
    if (!/mutual connection/i.test(a.textContent ?? '')) continue;
    // the line itself, not a block that holds it
    if ([...a.querySelectorAll('a[href], p')].some((x) => /mutual connection/i.test(x.textContent ?? '')))
      continue;
    const names = mutualNames(words(a));
    if (names.length) return names.map((name) => ({ name }));
  }
  return undefined;
}

/**
 * LinkedIn's id for the person, when a link on the card carries it: Message ("…recipient=ACoAA…"), or the line about
 * shared connections, which searches the connections of this one person ("…connectionOf=["ACoAA…"]"). Orbit needs it to
 * ask LinkedIn who else the two of them know.
 */
function memberIdOf(card: Element): string | undefined {
  const read = (selector: string, find: (href: string) => string | undefined) => {
    for (const a of card.querySelectorAll<HTMLAnchorElement>(selector)) {
      let href = a.getAttribute('href') ?? '';
      try {
        href = decodeURIComponent(href);
      } catch {
        // as written
      }
      const id = find(href);
      if (isMemberId(id)) return id;
    }
    return undefined;
  };
  return (
    read(
      'a[href*="/messaging/compose"]',
      (h) => h.match(/urn:li:fsd_profile:([\w-]+)/)?.[1] ?? h.match(/[?&]recipient=([\w-]+)/)?.[1],
    ) ??
    // one person only: a search over the connections of several says nothing about whose card this is
    read('a[href*="onnectionOf="]', (h) => h.match(/[?&](?:facetC|c)onnectionOf=\["?([\w-]+)"?\]/)?.[1])
  );
}

/** What only the student's own card has: LinkedIn offers to edit it. ("Open to work" is on anyone's.) */
const OWN = /^(?:open to$|(?:add profile section|enhance profile|edit intro|edit profile)\b)/i;

function isOwn(card: Element): boolean {
  for (const el of card.querySelectorAll('button, a, [role="button"]')) {
    if (OWN.test(clean(el.getAttribute('aria-label'))) || OWN.test(clean(el.textContent))) return true;
    const href = el.getAttribute('href') ?? '';
    if (/\/in\/[^/]+\/(?:edit|add-edit)\//.test(href)) return true;
  }
  return false;
}

/** Whose card this is, by its own links ("/in/ana-li/overlay/contact-info/"); undefined when it does not say. */
function cardSlug(card: Element): string | undefined {
  for (const a of card.querySelectorAll('a[href*="/overlay/"]')) {
    const m = (a.getAttribute('href') ?? '').match(/\/in\/([^/]+)\/overlay\//);
    if (!m) continue;
    try {
      return decodeURIComponent(m[1]!);
    } catch {
      return m[1];
    }
  }
  return undefined;
}

export interface ProfileOnPage {
  profile: ExtensionProfile;
  own: boolean;
  /** the slug the card itself carries, to tell a card left over from the last page */
  cardSlug?: string;
}

export function readProfile(doc: Document, slug: string): ProfileOnPage | undefined {
  const heading = nameHeading(doc);
  const name = heading ? words(heading) : titleName(doc.title);
  if (!heading || !name) return undefined;
  const card = topCard(doc, heading, cardActions(doc, heading));
  const all = lines(card, heading);
  const profile: ExtensionProfile = { slug, name: name.slice(0, 200) };
  const put = <K extends keyof ExtensionProfile>(k: K, v: ExtensionProfile[K] | undefined) => {
    if (v !== undefined) profile[k] = v;
  };
  put('memberId', memberIdOf(card));
  put('headline', headlineOf(all, name));
  put('company', companyOf(card));
  put('photoUrl', photoOf(card, name));
  put('degree', degreeOf(all));
  put('mutuals', mutualsOf(card));
  const from = cardSlug(card);
  return { profile, own: isOwn(card), ...(from ? { cardSlug: from } : {}) };
}
