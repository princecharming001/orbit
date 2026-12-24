/**
 * The way in, said in a word or two beside a mark: the sentences the search gives ("Also worked at Stripe") are read
 * for what they are about, so a row shows a logo and "Worked there" and keeps the sentence for the hover. A sentence
 * that is none of these is shown as it is.
 */

export interface ShortWay {
  /** what mark leads the words: a school or company logo by name, or a drawn sign */
  mark: 'logo' | 'home' | 'open' | 'grad' | 'degree' | 'other';
  words: string;
  /** the school, company or club whose logo leads */
  of?: string;
}

/** "Cornell University and worked at Stripe" is the school; the rest of the sentence is the hover's. */
const first = (s: string) => s.split(/\s+and\s+(?:worked|works)\b|[,.;]/)[0]!.trim();

const CLUB = /\b(club|society|fraternity|sorority)\b/i;

export function shortWay(sentence: string): ShortWay {
  const s = sentence.trim();
  // a club is said by its name, also when a profile lists it among the places someone worked
  let m = /^same (?:student )?club:\s*(.+)$/i.exec(s);
  if (m) return { mark: 'logo', of: m[1]!, words: m[1]! };
  m = /^(?:also worked at|you both worked at|you both interned at)\s+(.+)$/i.exec(s);
  if (m) {
    const of = first(m[1]!);
    return { mark: 'logo', of, words: CLUB.test(of) ? of : 'Worked there' };
  }
  m = /^(?:you both work at|works with you at)\s+(.+)$/i.exec(s);
  if (m) return { mark: 'logo', of: first(m[1]!), words: 'Same company' };
  m = /^(?:also (?:from|at)|you both went to|both went to)\s+(.+)$/i.exec(s);
  if (m) return { mark: 'logo', of: first(m[1]!), words: 'Alum' };
  if (/hometown/i.test(s)) return { mark: 'home', words: 'Hometown' };
  if (/(?:invites|talking with|time for|open to)\s+students/i.test(s))
    return { mark: 'open', words: 'Open to students' };
  if (/graduated recently/i.test(s)) return { mark: 'grad', words: 'Recent grad' };
  // anything else: its first clause; the hover keeps the rest
  return { mark: 'other', words: s.split(/[.,;](?:\s|$)/)[0]! };
}
