import { type ApiFailure, type ApiResult, type ApiRoutes, callApi, plainServerMessage } from './orbitApi';

/**
 * A draft written on Orbit's server, with its words shown as they come (`stream: true`). The words are a preview: only
 * the draft in the last event has been checked and saved, so nothing is kept, sent or approved before it. A server
 * that does not stream answers the whole draft at once, and that is passed on as it is.
 */
export type StreamedRoute = '/drafts/compose' | '/drafts/words' | '/replies/draft';

/** The words so far; empty again when the server throws a first try away and starts over. */
export interface DraftSoFar {
  subject: string;
  body: string;
}

/**
 * The connection ended before the draft did. The server still finishes and saves it, so the caller reads what the
 * server has instead of asking for a second one.
 */
export const STREAM_CUT = 'stream_cut';

type StreamEvent =
  | { type: 'delta'; field: 'body' | 'subject'; text: string }
  | { type: 'reset' }
  | { type: 'done'; draft: unknown }
  | { type: 'error'; status?: number; error?: { code?: string; message?: string } };

const cut = (): ApiFailure => ({
  ok: false,
  reason: 'network',
  code: STREAM_CUT,
  message: 'The connection dropped while Orbit was writing. The draft shows up here as soon as it is done.',
});

export async function callDraftStream<R extends StreamedRoute>(
  route: R,
  body: ApiRoutes[R][0],
  onText: (d: DraftSoFar) => void,
): Promise<ApiResult<ApiRoutes[R][1]>> {
  return callApi(route, { ...(body as object), stream: true } as unknown as ApiRoutes[R][0], {
    onStream: (res) => readDraftStream(res, onText) as Promise<ApiResult<ApiRoutes[R][1]>>,
  });
}

/** Reads the events of one answer to its end. */
export async function readDraftStream(
  res: Response,
  onText: (d: DraftSoFar) => void,
): Promise<ApiResult<{ draft: unknown }>> {
  if (!res.body) return cut();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const soFar: DraftSoFar = { subject: '', body: '' };
  let rest = '';
  let ending: ApiResult<{ draft: unknown }> | undefined;
  const take = (line: string) => {
    // a line that starts with a colon only keeps the connection open
    if (!line.startsWith('data:')) return;
    let e: StreamEvent;
    try {
      e = JSON.parse(line.slice(5)) as StreamEvent;
    } catch {
      return;
    }
    if (e.type === 'delta') {
      soFar[e.field] += e.text;
      onText({ ...soFar });
    } else if (e.type === 'reset') {
      soFar.subject = '';
      soFar.body = '';
      onText({ ...soFar });
    } else if (e.type === 'done') ending = { ok: true, value: { draft: e.draft } };
    else if (e.type === 'error')
      ending = {
        ok: false,
        reason: 'error',
        message: plainServerMessage(e.error?.message) ?? 'Orbit could not write this one.',
        status: e.status,
        code: e.error?.code,
      };
  };
  try {
    while (!ending) {
      const { done, value } = await reader.read();
      rest += decoder.decode(value, { stream: !done });
      const lines = rest.split(/\r?\n/);
      rest = done ? '' : (lines.pop() ?? '');
      for (const l of lines) take(l);
      if (done) break;
    }
  } catch {
    // the connection went, or it took too long
  }
  void reader.cancel().catch(() => undefined);
  return ending ?? cut();
}
