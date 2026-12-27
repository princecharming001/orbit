import { asksIn } from '@orbit/core/drafts/compose';
import {
  type ComposeRequest,
  introPair,
  type ModelRun,
  type PreparedCompose,
  prepareCompose,
} from '../../../../supabase/functions/_shared/compose/compose.ts';
import { loadDraft } from '../../../../supabase/functions/_shared/compose/drafts.ts';
import {
  askUserMarkers,
  type ComposeOutput,
} from '../../../../supabase/functions/_shared/compose/prompts.ts';
import { sendCards } from '../../../../supabase/functions/_shared/connect/sends.ts';
import { type IntroVia, openIntroRequest } from '../../../../supabase/functions/_shared/paths/outcomes.ts';
import { discardDraft } from '../../../../supabase/functions/_shared/sending/send.ts';
import { HttpError } from '../db.ts';
import { clean, joined, line } from '../text.ts';
import { type Call, tool } from '../tool.ts';
import { few, GROUP_SCHEMA, isGroup, readyToWrite, WANTED_SCHEMA, type Wanted } from '../writing.ts';

const MAX = 25;

interface Draft extends Wanted {
  subject?: string;
  body: string;
  sources?: string[];
  forward_note?: string;
  students_words?: boolean;
  replaces?: string;
}

type Saved =
  | { ok: true; ids: string[]; name: string; body?: string; better?: string[]; note?: string }
  | { ok: false; name: string; fix: string[] };

export const saveDrafts = tool<{ drafts: Draft[]; say?: string; group?: boolean }>({
  name: 'save_drafts',
  title: 'Save drafts',
  description:
    'Check and save messages you wrote (emails, LinkedIn messages, or connection requests with a note). Sends nothing. Call get_writing_context first. A draft that breaks a rule is not saved and comes back with what to fix: fix it and save it again. To change a saved draft, pass its id in replaces.',
  input: {
    type: 'object',
    properties: {
      drafts: {
        type: 'array',
        minItems: 1,
        maxItems: MAX,
        items: {
          type: 'object',
          properties: {
            ...WANTED_SCHEMA,
            subject: { type: 'string', maxLength: 200, description: 'Email only, not for replies.' },
            body: {
              type: 'string',
              minLength: 1,
              maxLength: 10_000,
              description: 'The message, ready to send.',
            },
            sources: {
              type: 'array',
              maxItems: 10,
              items: { type: 'string', maxLength: 40 },
              description: 'Ids of the facts from <research> the message uses.',
            },
            forward_note: {
              type: 'string',
              maxLength: 2000,
              description: 'intro_request only: the note about the student that the person can forward.',
            },
            students_words: {
              type: 'boolean',
              description:
                'true only when the student wrote or chose these exact words: saved as they are, without the style rules.',
            },
            replaces: {
              type: 'string',
              maxLength: 60,
              description: 'The id of the draft this one replaces.',
            },
          },
          required: ['person', 'body'],
          additionalProperties: false,
        },
      },
      say: {
        type: 'string',
        maxLength: 1500,
        description: 'The same words given to get_writing_context.',
      },
      group: GROUP_SCHEMA,
    },
    required: ['drafts'],
    additionalProperties: false,
  },
  scope: 'draft',
  hints: { readOnly: false, idempotent: true },
  card: 'drafts',
  async run(c, a) {
    const shared = { say: a.say, group: isGroup(a, a.drafts.length), said: a.group !== undefined };
    // the network is read once for all of them
    await c.world();
    const out = await few(a.drafts, async (d): Promise<Saved> => {
      try {
        return await saveOne(c, d, shared);
      } catch (e) {
        if (e instanceof HttpError) return { ok: false, name: line(d.person, 80), fix: [e.message] };
        throw e;
      }
    });
    const saved = out.filter((x) => x.ok);
    const ids = saved.flatMap((x) => x.ids);
    const text = joined(
      saved.length > 0 && `Saved ${saved.length} of ${out.length}. Nothing is sent.`,
      ...saved.map((x) =>
        joined(
          `- ${x.name}: draft id ${x.ids.join(', and the note to forward ')}`,
          x.body !== undefined && `  Orbit adjusted it to: ${JSON.stringify(x.body)}`,
          x.better?.length &&
            `  It does not fit the two of them yet. Rewrite it once and save it with replaces, unless the student wants it as it is:\n${x.better.map((f) => `  - ${f}`).join('\n')}`,
          x.note && `  Tell the student: ${x.note}.`,
        ),
      ),
      ...out.flatMap((x) =>
        x.ok
          ? []
          : [`- ${x.name}: NOT saved. Fix this and save again:\n${x.fix.map((f) => `  - ${f}`).join('\n')}`],
      ),
      ids.length > 0 &&
        'Show the student the words. When they want them sent, call review_and_send with the draft ids.',
    );
    if (!ids.length) throw new HttpError(422, 'needs_fixes', text);
    return { text, card: { drafts: await sendCards(c.db, c.userId, ids), appUrl: c.deps.appUrl } };
  },
});

async function saveOne(
  c: Call,
  d: Draft,
  shared: { say?: string; group: boolean; said: boolean },
): Promise<Saved> {
  const s = c.services;
  const old = d.replaces ? await loadDraft(c.db, c.userId, d.replaces) : undefined;
  if (old && !['draft', 'failed', 'cancelled'].includes(old.status))
    throw new HttpError(409, 'not_editable', `That draft is already ${old.status}, so it cannot be changed.`);
  // a message of a group corrected by itself is still a message of the group
  const group = shared.group || (!shared.said && old?.ask?.outreach === true);
  const { req, name, route } = await readyToWrite(c, d, { ...shared, group });
  const body = clean(d.body).trim();
  const intro = req.kind === 'intro_request';
  const p = await prepareCompose(s, { ...req, ...(intro ? { notePair: true } : {}) });
  const run = answer(p, body, d);
  const fix = d.students_words ? [] : issuesOf(p, run);
  if (askUserMarkers(`${body}\n${d.forward_note ?? ''}`).length)
    fix.push('ask the student for what [ASK USER: ...] stands for, and put their answer in the message');
  let blurb: { p: PreparedCompose; run: ModelRun } | undefined;
  if (intro) {
    const note = clean(d.forward_note).trim();
    if (!note) fix.push('forward_note is missing: the note about the student that they can forward');
    else {
      const b = await prepareCompose(s, { ...req, kind: 'forwardable_blurb' });
      blurb = { p: b, run: answer(b, note, { sources: d.sources }) };
      if (!d.students_words) fix.push(...issuesOf(b, blurb.run).map((x) => `forward_note: ${x}`));
    }
  }
  if (fix.length) return { ok: false, name, fix };

  // the same message saved twice (an assistant that asks again after a lost answer) is one draft
  const words = intro ? undefined : await p.words(run);
  if (words && !old) {
    const [same] = await c.db.sql<{ id: string }>`
      select id from orbit.drafts
       where user_id = ${c.userId}::uuid and person_id = ${req.personId}::uuid and kind = ${p.req.kind}
         and channel = ${req.channel} and status = 'draft'
         and coalesce(left(body, -length(E'\\n\\n' || (ask->>'footer'))), body)
             in (${words.body}, ${d.students_words ? body : words.body})
         and subject is not distinct from ${words.subject}
       order by created_at desc limit 1`;
    if (same) return { ok: true, ids: [same.id], name };
  }
  // what does not fit where the two of them stand is worth one rewrite, never a reason to keep it from being saved
  const better = d.students_words || old ? [] : p.fit(run.output!);
  let ids: string[];
  let kept: string;
  let note: string | undefined;
  if (intro && blurb && route) {
    // asked for already and not sent: this is the same request in other words, not a second one
    const [open] = await c.db.sql<{ via: IntroVia }>`
      select d.via from orbit.drafts d
        join orbit.intro_requests i on i.id::text = d.via->>'introRequestId' and i.user_id = d.user_id
       where d.user_id = ${c.userId}::uuid and d.person_id = ${req.personId}::uuid and d.kind = 'intro_request'
         and d.status in ('draft', 'failed') and i.target_person_id = ${req.targetPersonId!}::uuid
       order by d.created_at desc limit 1`;
    const via =
      open?.via ??
      (await openIntroRequest(c.db, c.userId, {
        introducerId: req.personId,
        targetId: req.targetPersonId!,
        goalId: null,
        ...route,
        now: c.now(),
      }));
    const withVia = (x: ComposeRequest): ComposeRequest => ({ ...x, via });
    const [a2, b2] = await Promise.all([
      prepareCompose(s, withVia(p.req)),
      prepareCompose(s, withVia(blurb.p.req)),
    ]);
    const pair = await introPair(a2, b2, { request: run, blurb: blurb.run });
    ids = [pair.request.draft.id, ...(pair.blurb ? [pair.blurb.draft.id] : [])];
    kept = pair.request.draft.body;
    note = pair.request.note;
    if (open) {
      const before = await c.db.sql<{ id: string }>`
        select id from orbit.drafts
         where user_id = ${c.userId}::uuid and via->>'introRequestId' = ${via.introRequestId ?? ''}
           and status in ('draft', 'failed') and id <> all(${ids}::uuid[])`;
      for (const x of before) await discardDraft(c.db, c.userId, x.id);
    }
  } else {
    const made = await p.finish(run);
    const { draft } = made;
    note = made.note;
    ids = [draft.id];
    kept = draft.body;
    // their own words stay as they typed them; a connection note still has to fit
    const footer = draft.ask?.footer;
    const theirs = footer ? `${body}\n\n${footer}` : body;
    if (d.students_words && !p.asNote && kept !== theirs) {
      await c.db.sql`
        update orbit.drafts set body = ${theirs}, body_original = ${theirs}
         where id = ${draft.id}::uuid and user_id = ${c.userId}::uuid and status = 'draft'`;
      kept = theirs;
    }
  }
  if (old) await discardDraft(c.db, c.userId, old.id);
  return {
    ok: true,
    ids,
    name,
    ...(kept !== body ? { body: kept } : {}),
    ...(better.length ? { better } : note ? { note } : {}),
  };
}

/** The assistant's words in the shape a composed message has. What it asks is read from the message itself. */
function answer(p: PreparedCompose, body: string, d: Pick<Draft, 'subject' | 'sources'>): ModelRun {
  const ask = asksIn(body)[0];
  const output: ComposeOutput = {
    subject: clean(d.subject).trim() || null,
    body,
    ask: { kind: ask ? p.askKind : 'none', text: ask ?? '' },
    hooks: (d.sources ?? [])
      .map((x) => x.replace(/[[\]\s]/g, ''))
      .filter(Boolean)
      .map((sourceId) => ({
        text: sourceId,
        sourceId,
      })),
  };
  return { output, attempts: 1, lastIssues: [] };
}

const SAY: Record<string, string> = {
  words_out_of_range: 'length',
  reading_grade: 'use simpler words and shorter sentences',
  no_ask: 'ask one clear question',
  several_asks: 'ask only one thing',
  subject_missing: 'add a subject',
  subject_length: 'subject length',
  subject_case: 'subject',
  subject_banned: 'this subject reads as spam',
  hook_missing: 'use at least one fact from <research> and put its id in sources',
  hook_source: 'sources',
  linkedin_too_long: 'too long for LinkedIn',
  connection_note_too_long: 'too long for a connection request note',
  unknown_detail:
    'not in what Orbit knows (save it with save_research or pass it in note or say, or leave it out)',
  banned_phrase: 'this phrase reads as a template, say it another way',
  em_dash: 'dashes',
  exclamation: 'exclamation marks',
};

function issuesOf(p: PreparedCompose, run: ModelRun): string[] {
  return p
    .check(run.output!)
    .filter((i) => {
      // with nothing known about them there is no source to name; the message can still be specific
      const code = i.split(':')[0]!;
      return p.sourceIds.length > 0 || (code !== 'hook_missing' && code !== 'hook_source');
    })
    .map((i) => {
      const at = i.indexOf(':');
      const said = SAY[i.slice(0, at)];
      return said ? `${said}:${i.slice(at + 1)}` : i;
    });
}
