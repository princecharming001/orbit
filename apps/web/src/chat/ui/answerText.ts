/**
 * An answer as plain text, for Copy: what the student reads in the thread (the words, then each card's list of people,
 * drafts or chats), not only the one headline line a card carries. Cards it does not know say their summary.
 */
import type { Person } from '@orbit/core';
import type { ResultEnvelope } from '../types';
import {
  readCompany,
  readDraft,
  readDrafts,
  readList,
  readPeople,
  readPerson,
  readPipeline,
  readText,
} from './cards/shapes';
import type { Block } from './threadStore';

const who = (p: Person): string => {
  const title = p.currentTitle?.trim();
  const org = p.currentOrganizationRaw?.trim();
  return `${p.displayName}${title ? `, ${title}` : ''}${org ? `${title ? ' at ' : ', '}${org}` : ''}`;
};

/** Markdown the thread draws, as the words a person would type: links keep their text, bold loses its stars. */
function plain(s: string): string {
  return s
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .trim();
}

function cardLines(env: ResultEnvelope): string[] {
  const d = env.data;
  switch (env.kind) {
    case 'people': {
      return readPeople(d).map((r) => `${who(r.person)}${r.why ? `. ${r.why}` : ''}`);
    }
    case 'person': {
      const r = readPerson(d);
      return r ? [who(r.person), ...r.facts, ...(r.nextMeeting ? [`Next: ${r.nextMeeting}`] : [])] : [];
    }
    case 'pipeline': {
      return readPipeline(d).items.map(
        (i) =>
          `${who(i.person)}${i.stageLabel ? ` (${i.stageLabel})` : ''}${i.nextStep ? `. Next: ${i.nextStep}` : ''}`,
      );
    }
    case 'draft': {
      const r = readDraft(d);
      const body = r?.draft?.bodyFinal ?? r?.draft?.bodyDraft;
      if (!r || !body) return [];
      const subject = r.draft?.subject;
      return [
        `${r.person ? `To ${r.person.displayName}` : r.personName ? `To ${r.personName}` : 'Draft'}`,
        ...(subject ? [`Subject: ${subject}`] : []),
        '',
        body,
      ];
    }
    case 'drafts': {
      return readDrafts(d).flatMap((r) => [
        `${r.personName ? `To ${r.personName}` : 'Draft'}${r.kindLabel ? ` (${r.kindLabel})` : ''}`,
        ...(r.text ? [r.text] : []),
        '',
      ]);
    }
    case 'company': {
      const c = readCompany(d);
      return [
        ...c.people.map(who),
        ...c.via.map((v) => `${v.target.displayName}, through ${v.through}`),
        ...(c.former.length ? [`Used to work there: ${c.former.map((p) => p.displayName).join(', ')}`] : []),
      ];
    }
    case 'list': {
      const l = readList(d);
      return [...(l.title ? [l.title] : []), ...l.items.map((i) => `${i.text}${i.sub ? `. ${i.sub}` : ''}`)];
    }
    case 'text': {
      const t = readText(d);
      return t.quote ? [t.quote] : [];
    }
    default:
      return [];
  }
}

/** The whole answer: its words and every card's content, a blank line between parts. */
export function answerAsText(blocks: Block[]): string {
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.type === 'text') {
      const t = plain(b.text);
      if (t) parts.push(t);
    } else if (b.type === 'tool' && b.envelope && b.envelope.kind !== 'error') {
      const env = b.envelope;
      const lines = cardLines(env).filter((l, i, all) => l.trim() || (i > 0 && all[i - 1]!.trim()));
      const head = env.summary?.trim();
      const body = lines.join('\n').trim();
      // the card's own headline leads its list, unless a text block already said it
      const said = !!head && parts.some((p) => p.includes(head));
      const text = [said ? '' : (head ?? ''), body].filter(Boolean).join('\n');
      if (text) parts.push(text);
    }
  }
  return parts.join('\n\n');
}
