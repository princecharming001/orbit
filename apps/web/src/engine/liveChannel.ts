/**
 * The student's live channel: a "look now" from the database the moment something of theirs changed (a reply came in, a
 * send went out), so the screen follows in a second or two instead of at the next poll.
 *
 * It is Supabase Realtime spoken directly over a WebSocket: join one channel, answer the heartbeat, listen. The address,
 * the public key and the channel's unguessable name come with /sync/status. A message carries nothing: what changed is
 * read through orbit-api with the student's session. When the socket cannot be held (a network that blocks WebSockets),
 * the poll in serverSync.ts still finds everything.
 */
export interface LiveAddress {
  url: string;
  key: string;
  topic: string;
}

/** Realtime closes a socket that has been quiet for a minute. */
export const HEARTBEAT_MS = 25_000;
export const RETRY_FIRST_MS = 2_000;
export const RETRY_MOST_MS = 5 * 60_000;

export interface LiveChannel {
  /** joined and listening: changes will be heard without asking */
  on: () => boolean;
  close: () => void;
}

/** Hold the channel open until `close`. `onNews` runs on each change, and on every join after the first (news missed). */
export function openLiveChannel(
  to: LiveAddress,
  onNews: () => void,
  Socket: typeof WebSocket = WebSocket,
): LiveChannel {
  const channel = `realtime:${to.topic}`;
  let ws: WebSocket | undefined;
  let beat: ReturnType<typeof setInterval> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let wait = RETRY_FIRST_MS;
  let closed = false;
  let joined = false;
  let joinedBefore = false;
  let unanswered = false;
  let ref = 0;

  const drop = () => {
    clearInterval(beat);
    joined = false;
    const old = ws;
    ws = undefined;
    if (old) {
      old.onopen = old.onmessage = old.onclose = old.onerror = null;
      old.close();
    }
  };
  const again = () => {
    drop();
    if (closed) return;
    clearTimeout(retry);
    // spread out, so everyone's browser does not come back in the same moment
    retry = setTimeout(connect, wait * (0.75 + Math.random() / 2));
    wait = Math.min(wait * 2, RETRY_MOST_MS);
  };
  const connect = () => {
    if (closed) return;
    const say = (topic: string, event: string, payload: unknown) =>
      ws?.send(JSON.stringify({ topic, event, payload, ref: String(++ref) }));
    try {
      ws = new Socket(
        `${to.url.replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=${encodeURIComponent(to.key)}&vsn=1.0.0`,
      );
    } catch {
      again();
      return;
    }
    unanswered = false;
    ws.onopen = () => {
      say(channel, 'phx_join', {
        config: { broadcast: { ack: false, self: false }, presence: { key: '' }, private: false },
      });
      beat = setInterval(() => {
        // the last heartbeat was never answered: the connection is gone, whatever the socket says
        if (unanswered) {
          again();
          return;
        }
        unanswered = true;
        say('phoenix', 'heartbeat', {});
      }, HEARTBEAT_MS);
    };
    ws.onmessage = (e) => {
      let m: { topic?: string; event?: string; payload?: { status?: string } };
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (m.topic === 'phoenix') {
        unanswered = false;
        return;
      }
      if (m.topic !== channel) return;
      if (m.event === 'broadcast') onNews();
      else if (m.event === 'phx_error' || m.event === 'phx_close') again();
      else if (m.event === 'phx_reply' && !joined) {
        if (m.payload?.status !== 'ok') {
          again();
          return;
        }
        joined = true;
        wait = RETRY_FIRST_MS;
        if (joinedBefore) onNews();
        joinedBefore = true;
      }
    };
    ws.onclose = again;
  };
  connect();
  return {
    on: () => joined,
    close: () => {
      closed = true;
      clearTimeout(retry);
      drop();
    },
  };
}
