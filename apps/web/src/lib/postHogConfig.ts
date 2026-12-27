/**
 * Whether this build counts how Orbit is used (docs/plan/57-posthog.md), and where to. Shared by the app and by
 * vite.config.ts, so the page's security policy and the code that sends always agree. No imports: both sides read it.
 */
export const DEFAULT_POSTHOG_HOST = 'https://us.i.posthog.com';

/**
 * The project key, or undefined for anything else. A project key starts with "phc_" and is made to be public. A
 * personal one ("phx_") can read and change the whole account, so it never counts as a key here.
 */
export function postHogKey(raw: string | undefined): string | undefined {
  const key = raw?.trim();
  return key && /^phc_[A-Za-z0-9_-]{16,}$/.test(key) ? key : undefined;
}

/** The address the counts go to: the US one unless another https address is given. Only its origin is used. */
export function postHogHost(raw: string | undefined): string {
  const host = raw?.trim();
  if (!host || !URL.canParse(host)) return DEFAULT_POSTHOG_HOST;
  const url = new URL(host);
  return url.protocol === 'https:' ? url.origin : DEFAULT_POSTHOG_HOST;
}

/** The page's security policy with this one host added to what it may call. Without a key, the page as it was. */
export function allowPostHogIn(html: string, key: string | undefined, host: string | undefined): string {
  if (!postHogKey(key)) return html;
  const origin = postHogHost(host);
  return html.replace(/connect-src ([^;"]*)/, (all, list: string) =>
    list.split(/\s+/).includes(origin) ? all : `connect-src ${list} ${origin}`,
  );
}

type Settings = { key: string | undefined; host: string; problem?: string };

/**
 * What a build counts with: a VITE_POSTHOG_KEY given to it (an empty one is "off"), else apps/web/posthog.json
 * (`file`, its text). Anything that is not a project key is left out, and `problem` says so; it never stops a build.
 */
export function postHogSettings(
  env: { VITE_POSTHOG_KEY?: string; VITE_POSTHOG_HOST?: string },
  file: string | undefined,
): Settings {
  let raw = env.VITE_POSTHOG_KEY;
  let host = env.VITE_POSTHOG_HOST;
  if (raw === undefined && file !== undefined) {
    try {
      const kept = JSON.parse(file) as { projectKey?: unknown; host?: unknown };
      raw = typeof kept.projectKey === 'string' ? kept.projectKey : undefined;
      host ??= typeof kept.host === 'string' ? kept.host : undefined;
    } catch {
      return {
        key: undefined,
        host: '',
        problem: 'apps/web/posthog.json cannot be read: nothing is counted.',
      };
    }
  }
  const key = postHogKey(raw);
  if (raw?.trim() && !key)
    return {
      key: undefined,
      host: '',
      problem: 'The PostHog key is not a project key (they start with phc_): left out, nothing is counted.',
    };
  return { key, host: key ? postHogHost(host) : '' };
}
