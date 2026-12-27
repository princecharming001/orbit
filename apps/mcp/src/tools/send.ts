import {
  cancelSend,
  editSend,
  MAX_BATCH,
  openSend,
  pollSend,
  pressSend,
  type SendCard,
  type SendView,
  sendCards,
} from '../../../../supabase/functions/_shared/connect/sends.ts';
import { recordDraftEdit } from '../../../../supabase/functions/_shared/voice/voice.ts';
import { HttpError, isUuid } from '../db.ts';
import { clean, joined, line } from '../text.ts';
import { type Call, tool } from '../tool.ts';
import { readTime, timeZoneOf } from '../when.ts';

/** Where the student approves when the box cannot be pressed in the chat. It works only when signed in as them. */
const pageOf = (c: Call, id: string) => `${c.deps.appUrl}/connect/send/${id}`;

/** What the box draws. */
export interface SendBox {
  id: string;
  /** the one-time code, only for an assistant known to keep it from its model */
  code?: string;
  link: string;
  state: SendView['state'];
  sendAt: string | null;
  results: SendView['results'];
  drafts: SendCard[];
  app: string;
}

const box = (c: Call, v: SendView, drafts: SendCard[], code?: string): { send: SendBox } => ({
  send: {
    id: v.id,
    ...(code ? { code } : {}),
    link: pageOf(c, v.id),
    state: v.state,
    sendAt: v.sendAt,
    results: v.results,
    drafts,
    app: c.deps.appUrl,
  },
});

const words = (d: Pick<SendCard, 'channel'>) => (d.channel === 'linkedin' ? 'LinkedIn' : 'email');

export const reviewAndSend = tool<{ draft_ids: string[]; send_at?: string }>({
  name: 'review_and_send',
  title: 'Open the Send box',
  description:
    'Open a box where the student reviews saved drafts and presses Send. Use it when they ask to send. It sends nothing itself: only the student can press Send. Pass every draft of a group in one call. Never say a message was sent because this returned.',
  input: {
    type: 'object',
    properties: {
      draft_ids: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_BATCH,
        items: { type: 'string', maxLength: 60 },
        description: 'Draft ids from save_drafts or get_today.',
      },
      send_at: {
        type: 'string',
        maxLength: 40,
        description:
          'Only when the student names a time: 2027-01-15 09:00, in their time zone. Email only, needs a membership. Leave out to send when they press.',
      },
    },
    required: ['draft_ids'],
    additionalProperties: false,
  },
  scope: 'send',
  needs: ['sending'],
  hints: { readOnly: false, idempotent: false },
  card: 'send',
  async run(c, a) {
    // someone who cannot be written to is said now, not found out after the press
    const no = await blocked(c, a.draft_ids);
    const said = [...no.values()].map((x) => `- ${x}`);
    const ids = a.draft_ids.filter((id) => !no.has(id));
    if (!ids.length) throw new HttpError(409, 'not_sendable', joined('This cannot be sent:', ...said));
    const v = await openSend(c.db, {
      userId: c.userId,
      appId: c.caller.appId,
      draftIds: ids,
      ...(a.send_at ? { sendAt: readTime(a.send_at, await timeZoneOf(c)) } : {}),
      member: await c.member(),
      now: c.now(),
    });
    const drafts = await sendCards(
      c.db,
      c.userId,
      v.items.map((i) => i.draftId),
    );
    const inChat = c.caller.host !== 'other';
    return {
      text: joined(
        `Nothing is sent yet. ${drafts.length === 1 ? 'One message is' : `${drafts.length} messages are`} ready for the student to send:`,
        ...drafts.slice(0, 10).map((d) => `- ${line(d.name, 80)}, by ${words(d)}`),
        drafts.length > 10 && `- and ${drafts.length - 10} more`,
        inChat
          ? `They press Send in the box. If no box shows, or its button does nothing, give them this link: ${pageOf(c, v.id)}`
          : `Give them this link to review and press Send: ${pageOf(c, v.id)}`,
        'It is open for 15 minutes.',
        said.length > 0 && joined('Left out, because they cannot be sent:', ...said),
      ),
      card: box(c, v, drafts, inChat ? v.code : undefined),
    };
  },
});

/** The drafts among these that the send itself would refuse, by id, and why (sending/send.ts keeps the same rules). */
async function blocked(c: Call, ids: string[]): Promise<Map<string, string>> {
  const rows = await c.db.sql<{
    id: string;
    name: string;
    dnc: boolean;
    no_email: boolean;
    no_linkedin: boolean;
  }>`
    select d.id, p.display_name as name, p.do_not_contact as dnc,
           d.channel = 'gmail' and p.primary_email is null as no_email,
           d.channel = 'linkedin' and not exists (
             select 1 from orbit.integration_accounts i
              where i.user_id = d.user_id and i.provider = 'linkedin' and i.status = 'active') as no_linkedin
      from orbit.drafts d join orbit.people p on p.id = d.person_id
     where d.user_id = ${c.userId}::uuid and d.id = any(${ids.filter(isUuid)}::uuid[])`;
  return new Map(
    rows.flatMap((r) => {
      const why = r.dnc
        ? 'they asked not to be contacted'
        : r.no_email
          ? 'Orbit has no email address for them. Ask the student for it and add it with update_person'
          : r.no_linkedin
            ? `LinkedIn is not connected. The student can connect it at ${c.deps.appUrl}/settings`
            : '';
      return why ? [[r.id, `${line(r.name, 80)}: ${why}.`] as const] : [];
    }),
  );
}

// ---- called by the box alone ----------------------------------------------------------------------------------------

const CODE = { type: 'string', minLength: 20, maxLength: 200 } as const;

const after = async (c: Call, v: SendView) => {
  const n = (s: string) => v.results.filter((r) => r.status === s).length;
  const sent = n('sent') + n('scheduled');
  const drafts = await sendCards(
    c.db,
    c.userId,
    v.items.map((i) => i.draftId),
  );
  c.changed();
  return {
    text:
      v.state === 'open'
        ? 'The box is open.'
        : `${v.state === 'sending' ? 'Sending' : v.state === 'done' ? 'Finished' : line(v.state)}: ${sent} of ${v.items.length} sent.`,
    card: box(c, v, drafts),
  };
};

export const approveSend = tool<{ code: string; past_safe?: boolean; look?: boolean }>({
  name: 'approve_send',
  title: 'Send',
  description: 'For the Send box only: the student pressed Send.',
  input: {
    type: 'object',
    properties: { code: CODE, past_safe: { type: 'boolean' }, look: { type: 'boolean' } },
    required: ['code'],
    additionalProperties: false,
  },
  scope: 'send',
  needs: ['sending'],
  hints: { readOnly: false, destructive: true, idempotent: true, openWorld: true },
  cardOnly: true,
  async run(c, a) {
    onlyInChat(c);
    const key = { code: a.code };
    const v = a.look
      ? await pollSend(c.services, c.userId, key, c.deps.behind)
      : await pressSend(c.services, c.userId, key, {
          via: 'chat',
          pastSafe: a.past_safe === true,
          behind: c.deps.behind,
        });
    return after(c, v);
  },
});

export const cancelSendTool = tool<{ code: string }>({
  name: 'cancel_send',
  title: 'Close the Send box',
  description: 'For the Send box only: the student chose not to send.',
  input: { type: 'object', properties: { code: CODE }, required: ['code'], additionalProperties: false },
  scope: 'send',
  hints: { readOnly: false, idempotent: true },
  cardOnly: true,
  async run(c, a) {
    onlyInChat(c);
    return after(c, await cancelSend(c.db, c.userId, { code: a.code }, c.now()));
  },
});

export const editDraft = tool<{ draft_id: string; body: string; subject?: string; code?: string }>({
  name: 'edit_draft',
  title: 'Save the changed words',
  description: "For Orbit's cards only: the student changed a message in the card.",
  input: {
    type: 'object',
    properties: {
      draft_id: { type: 'string', maxLength: 60 },
      body: { type: 'string', minLength: 1, maxLength: 20_000 },
      subject: { type: 'string', maxLength: 200 },
      code: CODE,
    },
    required: ['draft_id', 'body'],
    additionalProperties: false,
  },
  scope: 'draft',
  hints: { readOnly: false, idempotent: true },
  cardOnly: true,
  async run(c, a) {
    if (a.code) {
      onlyInChat(c);
      const edit = { draftId: a.draft_id, body: clean(a.body), subject: a.subject ?? null };
      return after(c, await editSend(c.db, c.userId, { code: a.code }, edit, c.now()));
    }
    if (!clean(a.body).trim()) throw new HttpError(400, 'empty', 'The message is empty.');
    const [d] = await c.db.begin(async (tx) => {
      const rows = await tx.sql<Parameters<typeof recordDraftEdit>[1]>`
        update orbit.drafts set body = ${clean(a.body).trim()},
               subject = case when channel = 'gmail' and ${a.subject ?? null}::text is not null
                              then ${line(a.subject, 200)} else subject end
         where id::text = ${a.draft_id} and user_id = ${c.userId}::uuid and status in ('draft', 'failed') returning *`;
      if (rows[0]) await recordDraftEdit(tx, rows[0]);
      return rows;
    });
    if (!d) throw new HttpError(409, 'not_editable', 'This draft can no longer be changed.');
    return {
      text: 'Saved.',
      card: { drafts: await sendCards(c.db, c.userId, [a.draft_id]), appUrl: c.deps.appUrl },
    };
  },
});

/** Hiding the box's tools from the model is up to the assistant, so only the ones Orbit knows to do it may press Send. */
function onlyInChat(c: Call): void {
  if (c.caller.host === 'other')
    throw new HttpError(
      403,
      'open_orbit',
      'Sending from this app happens on the Orbit site. Open the link to send.',
    );
}
