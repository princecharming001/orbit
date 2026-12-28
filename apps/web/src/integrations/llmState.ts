/**
 * What the screen needs to know about Orbit's AI without loading it: whether a feature may use the student's key, the
 * day's and the month's limits, and the words for a failure. Kept apart from integrations/anthropic.ts, which builds
 * and sends the requests, so the chat's first screen draws without the code that writes messages.
 */
import {
  dailyLlmCaps,
  type LlmFeature,
  llmFeatures,
  monthsLlmUsage,
  ownAiKey,
  ownKey,
  readPrefs,
  savedAiKey,
  todaysLlmUsage,
} from './prefs';
import { providerLabel } from './providers';

export const MODEL = 'claude-opus-5-5';
/**
 * The model the chat runs on. Sonnet 5.6 costs half of what Opus 5.5 does for the same tokens; it took the chat's
 * place after a side-by-side run of the simulated students (chat/__tests__/sim). To go back, change this one line:
 * Orbit's shared access serves every model in CHAT_MODELS.
 */
export const CHAT_MODEL = 'claude-sonnet-5-6';
/**
 * The models a chat may carry on with. A chat keeps the model it was started on, so its thinking and its cached
 * history stay valid, and a chat from before a change of CHAT_MODEL is never turned away.
 */
export const CHAT_MODELS: ReadonlySet<string> = new Set([CHAT_MODEL, 'claude-opus-5-5']);
/** Background classification and extraction, the same model the server runs these jobs on. */
export const LIGHT_MODEL = 'claude-haiku-5-5';

/** A key is saved on this device (one Anthropic turned down included). Whether a feature may use it is `llmEnabled(feature)`. */
export function hasLlm(): boolean {
  return !!savedAiKey(readPrefs());
}

/** A key is saved that works as far as Orbit knows, and the student turned this feature on (drafting is on by default, the rest are opt-in). */
export function llmEnabled(feature: LlmFeature): boolean {
  const p = readPrefs();
  return !!ownKey(p) && llmFeatures(p)[feature];
}

export type LlmFailureReason =
  | 'auth'
  | 'permission'
  | 'network'
  | 'rate_limit'
  | 'server'
  | 'refusal'
  | 'bad_output'
  | 'cap'
  | 'shared_limit'
  | 'aborted'
  | 'other';

export class LlmError extends Error {
  constructor(
    readonly reason: LlmFailureReason,
    /** Plain-language explanation, safe to show to the student. */
    message: string,
    /** The underlying technical error, for the console only; never shown in the UI. */
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

/** Notification copy for a failure: what happened and what Orbit does instead. */
export function describeLlmFailure(e: LlmError): {
  title: string;
  body: string;
} {
  const fallback = 'Orbit is using its own templates and rules until this is fixed.';
  const own = ownAiKey(readPrefs());
  const { name, maker } = providerLabel(own);
  switch (e.reason) {
    case 'auth':
      return {
        title: `Your ${name} key stopped working`,
        body: `${maker} rejected the API key. ${fallback} Save a working key in AI settings.`,
      };
    case 'permission':
      return {
        title: `Your ${name} key cannot use this model`,
        body: `The API key does not have access to ${own && own.provider !== 'anthropic' ? 'the model Orbit asked for' : `${CHAT_MODEL} or ${MODEL}`}. ${fallback}`,
      };
    case 'network':
      return {
        title: `Could not reach ${name}`,
        body: `The request to ${maker} did not go through. Check your connection or any extension that blocks requests. ${fallback}`,
      };
    case 'rate_limit':
      return {
        title: `${name} is rate limited`,
        body: `${maker} is limiting requests on your key. Orbit is using its own templates for now and will try again later.`,
      };
    case 'server':
      return {
        title: 'Claude had a server error',
        body: `${e.message} ${fallback}`,
      };
    case 'refusal':
      return {
        title: 'Claude declined a request',
        body: 'Claude would not answer one request, so Orbit used its own template for it.',
      };
    case 'bad_output':
      return {
        title: 'Claude returned an unusable answer',
        body: 'The answer did not match what Orbit asked for, so Orbit used its own template instead.',
      };
    // short and human: in the chat the title is the card's heading and the body its one line
    case 'cap':
      return e.message === MONTHLY_CAP_MESSAGE
        ? {
            title: "You've reached this month's limit for your key",
            body: 'It resets on the 1st. You can raise it in AI settings.',
          }
        : {
            title: "You've reached today's AI limit",
            body: 'It resets tomorrow. You can change it in AI settings.',
          };
    case 'shared_limit': {
      const back = e.message.match(/comes back on ([A-Z][a-z]+ \d{1,2})/)?.[1];
      if (/this month's Claude that Orbit includes/.test(e.message))
        return {
          title: "You've used this month's included AI",
          body: `It's back${back ? ` on ${back}` : ' next month'}. Add your own key to keep going now.`,
        };
      if (/unavailable right now/.test(e.message))
        return {
          title: "Orbit's AI is taking a break",
          body: "It'll be back soon. Add your own key to keep going now.",
        };
      if (/enough of this/.test(e.message))
        return { title: "Orbit's AI has done enough of this for today", body: "It's back tomorrow." };
      return {
        title: "Orbit's AI is resting for today",
        body: "It's back tomorrow. Add your own key to keep going now.",
      };
    }
    case 'aborted':
      return {
        title: 'Stopped',
        body: 'You stopped this request. Nothing else was changed.',
      };
    default:
      return {
        title: 'Claude request failed',
        body: `${e.message} ${fallback}`,
      };
  }
}

/** The words of the cap error when the monthly limit the student set for their own key is reached. */
export const MONTHLY_CAP_MESSAGE = "You've reached this month's limit for your key.";

/**
 * The cap error when today's usage is at or over either daily limit, or (on the student's own key) this month's use is
 * at the monthly limit they set in AI settings; else undefined.
 */
export function overDailyCap(): LlmError | undefined {
  const p = readPrefs();
  const monthCap = p.ownKeyMonthlyTokens;
  if (ownKey(p) && monthCap && monthsLlmUsage(p).own.tokens >= monthCap)
    return new LlmError('cap', MONTHLY_CAP_MESSAGE);
  const usage = todaysLlmUsage(p);
  const { requests: reqCap, tokens: tokCap } = dailyLlmCaps(p);
  if (usage.requests >= reqCap)
    return new LlmError('cap', `Orbit has made ${usage.requests} Claude requests today, your daily limit.`);
  if (usage.inputTokens + usage.outputTokens >= tokCap)
    return new LlmError(
      'cap',
      `Orbit has used ${(usage.inputTokens + usage.outputTokens).toLocaleString('en-US')} Claude tokens today, your daily limit.`,
    );
  return undefined;
}
