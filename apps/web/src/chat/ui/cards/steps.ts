/**
 * The next steps each card offers, worked out from the result alone, so the card and the chat agree on them: the card
 * draws them as chips, and the no-key router reads them when the student answers "do it", "yes" or "the second one"
 * right after a card (agent/routerThread.ts). Each step's message is a sentence the router turns into a tool call.
 */
import { MEDIUM_TIE } from '@orbit/core';
import type { ResultEnvelope } from '../../types';
import {
  addTarget,
  afterStage,
  askForIntro,
  introTo,
  nameList,
  prepFor,
  showDrafts,
  warmUpFirst,
  writeNow,
  writeTo,
  writeToEach,
} from './next';
import type { NextStep } from './parts';
import type { RouteView, WarmIntro } from './shapes';
import {
  readCompany,
  readImport,
  readList,
  readNote,
  readPeople,
  readPeopleQuery,
  readPerson,
  readPipeline,
  readRoutes,
  readSkipped,
  readText,
  readUndo,
  unpack,
} from './shapes';

/** The intro chain a route or a warm intro is: "Maya Chen > Daniel Okafor", for matching one with the other. */
export const chainKey = (names: string[]) =>
  names
    .filter((n) => n.toLowerCase() !== 'you')
    .map((n) => n.toLowerCase())
    .join('>');

/** A routes card's rows: the routes strongest first, each with the warm intro along the same chain, then the rest. */
export function routeRows(d: unknown) {
  const { routes, warmIntros } = readRoutes(d);
  return rowsFrom(routes, warmIntros);
}

/** The same rows from routes already read (the card for several people reads each person's once). */
export function rowsFrom(routes: RouteView[], warmIntros: WarmIntro[]) {
  const sorted = [...routes].sort((a, b) => b.score - a.score);
  const warmByChain = new Map(warmIntros.map((w) => [chainKey(w.hops), w]));
  const merged = new Set<(typeof warmIntros)[number]>();
  const rows = sorted.map((r) => {
    const w = warmByChain.get(chainKey(r.names));
    if (w) merged.add(w);
    return { r, w };
  });
  return { sorted, rows, rest: warmIntros.filter((w) => !merged.has(w)) };
}

/** The steps a result offers, at most three, in the order the card shows them. */
export function cardSteps(toolName: string, env: ResultEnvelope): NextStep[] {
  return stepsOf(toolName, env).slice(0, 3);
}

function stepsOf(toolName: string, env: ResultEnvelope): NextStep[] {
  const d = env.data;
  switch (env.kind) {
    case 'settings': {
      // a target company just added: taking it back is one tap on Undo (removing still asks before it happens)
      if (toolName !== 'manage_target_company') return [];
      const added = (unpack(d) as { added?: unknown } | undefined)?.added;
      const names = Array.isArray(added) ? added.filter((x): x is string => typeof x === 'string') : [];
      return names.length === 1 ? [{ label: 'Undo', message: `Remove ${names[0]} from my targets` }] : [];
    }
    case 'person': {
      const r = readPerson(d);
      if (!r) return [];
      // just hidden: the one thing to offer is taking it back
      if (r.person.hiddenAt || /^Hid\b/.test(env.summary))
        return [
          {
            label: 'Show again',
            message: `Unhide ${r.person.displayName}`,
            run: {
              tool: 'update_person',
              input: { personId: r.person.id, unhide: true },
              done: 'Shown again',
            },
          },
        ];
      const { person, chat, questions } = r;
      const steps: NextStep[] = [];
      // a change just made (how they know them): the way back is one tap
      const back = readUndo(d);
      if (back)
        steps.push({
          label: 'Undo',
          message: `Undo that change for ${person.displayName}`,
          run: { tool: back.tool, input: back.input, done: 'Put back' },
        });
      // prepping: the whole prep deck is the next thing, beside the chat
      if (questions.length)
        steps.push({ ...prepFor(person.displayName, person.id), label: 'Open the full prep' });
      if (!r.nextMessage?.wait) steps.push(writeTo(person.displayName, r.nextMessage?.kind, person.id));
      if ((chat?.stage === 'scheduled' || chat?.stage === 'scheduling') && !questions.length)
        steps.push(prepFor(person.displayName, person.id));
      if (!chat && person.strength < MEDIUM_TIE) steps.push(introTo(person.displayName, person.id));
      return steps;
    }
    case 'people': {
      const people = readPeople(d);
      const { query } = readPeopleQuery(d);
      const target = readRoutes(d).to;
      if (!people.length) return [];
      const names = people.map((p) => p.person.displayName);
      const ids = people.map((p) => p.person.id);
      // mutual connections: ask the closest one for the intro
      if (target && people[0])
        return [
          askForIntro(people[0].person.displayName, target.displayName, people[0].person.id, target.id),
        ];
      // a list (not a name search that needs a pick): one draft each
      if (!query || people.length === 1) {
        const each =
          people.length === 1 ? writeTo(names[0]!, undefined, ids[0]) : writeToEach(names, undefined, ids);
        return each ? [each] : [];
      }
      return [];
    }
    case 'drafts': {
      const skipped = readSkipped(d);
      const warmUp = skipped.find((s) => /linkedin only/i.test(s.why));
      // no email on file: the same message on LinkedIn, one tap, instead of a dead end
      const noEmail = [
        ...new Set(skipped.filter((s) => /no email on file/i.test(s.why)).map((s) => s.name)),
      ].slice(0, 5);
      const onLinkedIn: NextStep[] = noEmail.length
        ? [
            {
              label:
                noEmail.length === 1
                  ? `Write to ${noEmail[0]!.split(' ')[0]} on LinkedIn`
                  : 'Write to the others on LinkedIn',
              message:
                noEmail.length === 1
                  ? `Draft a LinkedIn message to ${noEmail[0]}`
                  : `Draft a LinkedIn message to each of: ${nameList(noEmail)}`,
            },
          ]
        : [];
      return [...(warmUp ? [writeTo(warmUp.name, undefined, warmUp.id)] : []), ...onLinkedIn];
    }
    case 'pipeline': {
      const { items } = readPipeline(d);
      const quiet = items.filter((i) => i.quiet);
      if (items.length === 1) {
        const one = items[0]!;
        // a move the student just made: Undo is one tap, and a chat with no time set is not prepped for yet
        const back = readUndo(d);
        const noTime = (unpack(d) as { needsTime?: boolean } | undefined)?.needsTime === true;
        const undo: NextStep[] = back
          ? [
              {
                label: 'Undo',
                message: `Undo the move for ${one.person.displayName}`,
                run: { tool: back.tool, input: back.input, done: 'Moved back' },
              },
            ]
          : [];
        const step = one.quiet
          ? writeTo(one.person.displayName, 'bump', one.person.id)
          : noTime
            ? undefined
            : afterStage(one.person.displayName, one.stage, one.person.id);
        return [...undo, ...(step ? [step] : [])];
      }
      if (quiet.length) {
        const each = writeToEach(
          quiet.map((q) => q.person.displayName),
          'bump',
          quiet.map((q) => q.person.id),
        );
        if (!each) return [];
        return [
          quiet.length === items.length || quiet.length === 1
            ? each
            : {
                label: quiet.length <= 5 ? `Follow up with the ${quiet.length} quiet ones` : each.label,
                message: each.message,
                run: each.run,
              },
        ];
      }
      return [];
    }
    case 'routes': {
      const { to, routes, stories, warmIntros } = readRoutes(d);
      if (!routes.length && !stories.length && !warmIntros.length) return [];
      const { sorted, rest } = routeRows(d);
      const best = sorted[0];
      if (!to) return [];
      if (best && best.names.length > 1)
        return [askForIntro(best.names[0]!, to.displayName, best.hops[0]?.id, to.id)];
      // a Village introducer only when they are someone in Orbit, so the request has someone to go to
      if (!best && rest[0]?.introducerId && rest[0].hops.length > 2)
        return [askForIntro(rest[0].introducer, to.displayName, rest[0].introducerId, to.id)];
      return [writeTo(to.displayName, undefined, to.id)];
    }
    case 'note': {
      const n = readNote(d);
      if (n.notes.length || n.candidates.length) return [];
      // Orbit guessed who the note is about: one tap files it
      if (n.unmatched && n.person && n.noteId)
        return [
          {
            label: `Yes, about ${n.person.firstName}`,
            message: `Yes, that note was about ${n.person.displayName}`,
            run: {
              tool: 'rematch_note',
              input: { noteId: n.noteId, personId: n.person.id },
              done: 'Filed',
            },
          },
        ];
      // a note that only mentions someone: did they talk?
      if (n.askTalked && n.person && n.noteId)
        return [
          {
            label: `We talked`,
            message: `Yes, ${n.person.displayName} and I talked`,
            run: {
              tool: 'rematch_note',
              input: { noteId: n.noteId, personId: n.person.id, talked: true },
              done: 'Chat moved on',
            },
          },
        ];
      if (n.person && n.thankYouDraftId)
        return [
          {
            label: 'Review the thank-you',
            message: `Open the thank-you draft to ${n.person.displayName}`,
            open: `/people/${n.person.id}?open=${encodeURIComponent(n.thankYouDraftId)}`,
          },
        ];
      if (n.person) return [writeTo(n.person.displayName, undefined, n.person.id)];
      return [];
    }
    case 'company': {
      const { name, people, target, focus, known, ways } = readCompany(d);
      if (!name) return [];
      const steps: NextStep[] = [];
      // a company Orbit has nothing on is never put on the targets from here: a slip would become one
      if (known === false) return steps;
      if (focus === 'intro') {
        // a way in: write to the person there, or ask the person who can introduce the student
        const asks = ways
          .filter((w) => w.kind !== 'cold')
          .slice(0, 2)
          .map((w) =>
            w.kind === 'warm' && w.via
              ? askForIntro(w.via.name, w.person.displayName, w.via.id, w.person.id)
              : writeTo(w.person.displayName, undefined, w.person.id),
          );
        steps.push(...asks);
        if (!target) steps.push(addTarget(name));
        return steps;
      }
      // one good first message, to the person who leads the list (the answer ranks them by fit), not a draft to all of them
      if (people[0]) steps.push(writeTo(people[0].displayName, undefined, people[0].id));
      if (!target) steps.push(addTarget(name));
      return steps;
    }
    case 'import':
      return /linkedin/i.test(readImport(d).source ?? '')
        ? [{ label: 'Who should I meet', message: 'Who should I meet?' }]
        : [];
    case 'list': {
      const { title, items } = readList(d);
      if (!items.length) return [];
      const heading = title ?? firstSentence(env.summary);
      const steps: NextStep[] = [];
      if (toolName === 'find_people') {
        // everyone on the list who is not in Orbit yet joins in place (plan 37 §4)
        const recs = items.flatMap((i) => (i.id && !i.known ? [i.id] : []));
        steps.push(
          recs.length
            ? {
                label: 'Add them to People',
                message: 'Add them all to People',
                run: {
                  tool: 'add_sourced',
                  input: { recommendationIds: recs.slice(0, 20) },
                  done: 'Added to People',
                },
              }
            : { label: 'Add them to People', message: 'Add them all to People' },
        );
      }
      const researched = heading.match(/^Research on (.+)$/)?.[1];
      if (researched) steps.push(writeTo(researched));
      if (toolName === 'list_due') steps.push(showDrafts);
      return steps;
    }
    case 'text': {
      // mutual connections need LinkedIn live: Orbit's own routes still answer the question
      const mutual = unpack(d) as { target?: { name?: string }; reason?: string } | undefined;
      if (toolName === 'get_mutual_connections' && mutual?.target?.name)
        return [
          introTo(mutual.target.name, (mutual.target as { id?: string }).id),
          { label: 'Connect LinkedIn', message: 'Connect my LinkedIn' },
        ];
      const { warmUpFor, wait } = readText(d);
      if (warmUpFor)
        return [
          writeNow(warmUpFor.displayName, warmUpFor.id),
          warmUpFirst(warmUpFor.displayName, warmUpFor.id),
        ];
      if (wait)
        return [
          {
            ...writeTo(
              wait.person.displayName,
              wait.reason === 'too_soon' || wait.reason === 'away' ? 'bump' : 'nurture',
              wait.person.id,
            ),
            label: 'Write anyway',
          },
        ];
      return [];
    }
    default:
      return [];
  }
}

function firstSentence(s: string): string {
  const m = s.match(/^.*?[.?!](?=\s|$)/);
  return (m ? m[0] : s).replace(/\.$/, '');
}
