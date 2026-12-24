/**
 * The AI providers a student can bring their own key from, and what Orbit needs to know about each: the name it shows,
 * where requests go, the model it uses unless the student picks another, and what a key looks like.
 */
import type { AiProvider, OwnAiKey } from './prefs';

export interface ProviderInfo {
  id: AiProvider;
  /** what the tile and the chat call it */
  name: string;
  /** who bills the student for it */
  maker: string;
  /** the site whose icon stands for it (AppMark); none for "Other" */
  logo?: string;
  /** the Chat Completions address; none for Anthropic (the SDK's own) and "Other" (the student's) */
  baseUrl?: string;
  /** the model Orbit asks for unless the student names another; none where the student must */
  defaultModel?: string;
  keyPlaceholder: string;
  /** where to make a key */
  keysUrl?: string;
}

export const PROVIDERS: Record<AiProvider, ProviderInfo> = {
  anthropic: {
    id: 'anthropic',
    name: 'Claude',
    maker: 'Anthropic',
    logo: 'claude.ai',
    keyPlaceholder: 'sk-ant-…',
    keysUrl: 'https://console.anthropic.com/settings/keys',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    maker: 'OpenAI',
    logo: 'openai.com',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1-mini',
    keyPlaceholder: 'sk-…',
    keysUrl: 'https://platform.openai.com/api-keys',
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini',
    maker: 'Google',
    logo: 'gemini.google.com',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    keyPlaceholder: 'AIza…',
    keysUrl: 'https://aistudio.google.com/apikey',
  },
  compatible: {
    id: 'compatible',
    name: 'Other',
    maker: 'your provider',
    keyPlaceholder: 'Your API key',
  },
};

export const PROVIDER_ORDER: AiProvider[] = ['anthropic', 'openai', 'gemini', 'compatible'];

/** The provider a pasted key is most likely from, by its shape. */
export function guessProvider(key: string): AiProvider | undefined {
  const k = key.trim();
  if (/^sk-ant-/.test(k)) return 'anthropic';
  if (/^AIza[A-Za-z0-9_-]{20,}$/.test(k)) return 'gemini';
  if (/^sk-[A-Za-z0-9_-]{20,}$/.test(k)) return 'openai';
  return undefined;
}

/** The model a request on this key asks for. */
export function providerModel(cfg: OwnAiKey): string {
  return cfg.model?.trim() || PROVIDERS[cfg.provider].defaultModel || '';
}

/** Where Chat Completions requests go for this key: the provider's, or the address the student gave. */
export function providerBaseUrl(cfg: OwnAiKey): string {
  const raw = (cfg.provider === 'compatible' ? cfg.baseUrl : PROVIDERS[cfg.provider].baseUrl) ?? '';
  return raw
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/, '');
}

/** An "Other" address Orbit can send a key to: https, or http on this computer only. */
export function baseUrlProblem(url: string | undefined): string | undefined {
  const u = (url ?? '').trim();
  if (!u) return 'Add the address of the service.';
  let parsed: URL;
  try {
    parsed = new URL(u);
  } catch {
    return 'That address does not look right. It starts with https://.';
  }
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:'))
    return 'Use an https:// address, so your key is sent safely.';
  return undefined;
}

/** What the chat calls the AI on this key: "Claude", "OpenAI", "Gemini" or "your AI". */
export function providerLabel(cfg: OwnAiKey | undefined): { name: string; maker: string } {
  if (!cfg) return { name: 'Claude', maker: 'Anthropic' };
  const p = PROVIDERS[cfg.provider];
  return cfg.provider === 'compatible'
    ? { name: 'your AI', maker: 'your AI provider' }
    : { name: p.name, maker: p.maker };
}
