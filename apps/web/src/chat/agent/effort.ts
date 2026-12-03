/**
 * Auto mode (plan 37 §5): Orbit picks Quick or Smart for each turn, model-free and in microseconds. Quick is Claude at
 * `low` effort for lookups, small talk, taps and short replies; Smart is `medium` (the chat's default) for drafting,
 * advice, judgement calls and anything the no-key router cannot name. When unsure it picks Smart: a wrong Quick costs
 * the student an answer, a wrong Smart costs a few cents.
 *
 * The level travels as a per-message effort change in the conversation (loop.ts), never as a change to the request's
 * own effort, so moving between levels keeps the prompt cache. Such a change only takes hold at the student's next
 * message, so a turn cannot move up halfway through; instead, a turn that ended up drafting makes the next one Smart.
 *
 * Pure small talk ("hi", "thanks", "lol") is Quick and marked `fast`: Auto then answers it on the fast path
 * (fastReply.ts), the light model with no tools, the way fast chat products answer a greeting.
 */
import { parsePick } from '../clarify';
import type { ToolSpec } from '../types';
import type { RouterIntent } from './router';
import { readSocial, type SocialAct } from './smallTalk';

export type Effort = 'low' | 'medium';

export interface EffortChoice {
  effort: Effort;
  /** why, in a few words, for the usage record and the tests */
  reason: string;
  /**
   * The fast path (agent/fastReply.ts): pure small talk ("hi", "thanks", "lol", "bye") that needs no tool, no
   * thinking and none of the deep context, answered by the light model in one or two sentences. Only ever set on a
   * Quick choice.
   */
  fast?: boolean;
}

/**
 * What the fast path answers: a greeting, how are you, thanks, a laugh, a goodbye. Never feelings (stressed,
 * frustrated), who Orbi is, a joke, sums or anything that may need a fact or a tool; those keep the full path.
 */
export const FAST_ACTS: ReadonlySet<SocialAct> = new Set<SocialAct>([
  'greet',
  'here',
  'back',
  'missme',
  'howareyou',
  'wyd',
  'fine',
  'chill',
  'thanks',
  'compliment',
  'laugh',
  'wow',
  'bye',
]);
/** What the router answers small talk with: a line and pills, or the setup card on an empty account. */
const SMALL_TALK_TOOLS = new Set(['offer_choices', 'show_setup']);
/** The fast path is for a few words; anything longer may hold more than small talk. */
export const FAST_MAX_WORDS = 8;
const FAST_MAX_CHARS = 60;

/** Whether a message is small talk and nothing else: one of FAST_ACTS, with no ask after it. */
export function isPureSmallTalk(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > FAST_MAX_CHARS || t.split(/\s+/).length > FAST_MAX_WORDS) return false;
  const s = readSocial(t);
  if (!s.act || !FAST_ACTS.has(s.act) || s.rest) return false;
  return (s.also ?? []).every((a) => FAST_ACTS.has(a) || a === 'ack');
}

/** Tools whose work is a judgement call: a turn that reaches for one wants Smart, and so does the turn after it. */
export const JUDGEMENT_TOOLS = new Set([
  'create_draft',
  'create_drafts',
  'draft_to_matching',
  'redraft_with_inputs',
  'update_draft_body',
  'draft_reply',
  'answer_reply',
  'ask_for_intro',
  'ask_friend_for_intro',
  'respond_to_friend_ask',
  'plan_for_posting',
  'set_goal',
  'draft_warmup_comment',
  'pick_prep_questions',
  'lookup_playbook',
  'week_review',
]);

/** Changes that are bookkeeping, not judgement: moving a chat, adding a target, a note, a setting. */
const MECHANICAL = new Set([
  'move_pipeline_stage',
  'undo_stage_move',
  'manage_target_company',
  'delete_target_company',
  'hide_person',
  'update_person',
  'add_person',
  'add_sourced',
  'save_suggested_contacts',
  'manage_suggestion',
  'dismiss_suggestion',
  'manage_recommendation',
  'complete_action_item',
  'mark_warmup_step',
  'remember',
  'forget',
  'forget_voice_note',
  'update_settings',
  'update_limits',
  'set_llm_feature',
  'pause_outreach',
  'discard_draft',
  'undo_send',
  'show_setup',
  'open_page',
  'offer_choices',
]);

/** Words that ask for thought: advice, a plan, a draft, a judgement. */
const THINK =
  /\b(?:should i|should we|what do you think|what would you|how (?:do|can|should|would) i|help me|advice|why|worth it|strategy|plan for|prep me|prepare|draft|write|rewrite|reword|reply|respond|bump|follow ?up|thank(?:-| )?you note|intro(?:duce|duction)?|cover letter|negotiat\w*|compare|decide|pros and cons|is it (?:weird|ok|okay|rude|normal)|what now|what next|next steps?)\b/i;

/** A reply that only acknowledges or answers yes or no. */
const ACK =
  /^(?:y(?:es|ep|eah|up)?|no(?:pe)?|nah|ok(?:ay)?|k|sure|cool|great|nice|thanks?(?: you)?|thx|ty|got it|sounds good|perfect|done|lol|haha|bye|cheers)[.!?]*$/i;

/** A short question about what is on file ("when is my next chat", "how many replied"), with no ask for thought. */
const LOOKUP_QUESTION =
  /^(?:when(?:'s| is| was| are)|where(?:'s| is)|how many|how much|who(?:'s| is| are)|what(?:'s| is| are) (?:my|on)|which of my|show|list|open)\b/i;

export interface EffortContext {
  /** what the no-key router makes of the message (it reads people, companies and the thread) */
  intent?: RouterIntent;
  registry?: ReadonlyMap<string, ToolSpec>;
  /** the turn before this one reached for a judgement tool */
  afterJudgement?: boolean;
  /** Orbi's last reply ended in a question the student is answering */
  answeringQuestion?: boolean;
}

export function pickEffort(raw: string, ctx: EffortContext = {}): EffortChoice {
  const text = raw.trim();
  // a tap on a question back finishes the ask it interrupted: that ask decides
  const pick = parsePick(text);
  if (pick) return pick.ask ? pickEffort(pick.ask, { ...ctx, answeringQuestion: false }) : low('a pick');
  if (ctx.afterJudgement) return medium('after a draft');
  const words = text.split(/\s+/).filter(Boolean).length;
  if (text.length > 300 || /https?:\/\//i.test(text)) return medium('a long message or a link');
  if (THINK.test(text)) return medium('asks for thought');
  const intent = ctx.intent;
  // pure small talk that the router would answer in words (with pills at most), not with a tool that does
  // something: the light model answers it on its own
  const fast = (intent?.kind !== 'tool' || SMALL_TALK_TOOLS.has(intent.tool)) && isPureSmallTalk(text);
  if (ACK.test(text))
    return ctx.answeringQuestion ? medium('answers a question') : low('an acknowledgement', fast);
  if (fast) return ctx.answeringQuestion ? medium('answers a question') : low('small talk', true);
  if (intent?.kind === 'tool') {
    const spec = ctx.registry?.get(intent.tool);
    if (JUDGEMENT_TOOLS.has(intent.tool)) return medium('a judgement tool');
    if (intent.andThen?.length) return medium('two asks in one');
    if (spec?.kind === 'read') return low('a lookup');
    if (MECHANICAL.has(intent.tool)) return low('a small change');
    return medium('a change');
  }
  // small talk (a greeting, thanks, a laugh) is Quick; a statement about their plans is not small talk
  if (readSocial(text).act && words <= 12)
    return ctx.answeringQuestion ? medium('answers a question') : low('small talk', fast);
  if (LOOKUP_QUESTION.test(text) && words <= 10) return low('a question about their data');
  return medium('the router cannot name it');
}

const low = (reason: string, fast = false): EffortChoice =>
  fast ? { effort: 'low', reason, fast } : { effort: 'low', reason };
const medium = (reason: string): EffortChoice => ({ effort: 'medium', reason });
